import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { Serial, isRecord, tryParseJson } from "@oh-my-pi/pi-utils";
import { accept, dispatchIdOf, verify, type Assignment } from "./assignment";
import { currentTarget, launch, launchOptions, projects, refresh, type Target, type Worker } from "./dispatch";
import { answered, chatMail, inbox, pointer, mailView, receive, replyId, verifyChat, type Mailbox } from "./mail";
import { OrcaError, type Call } from "./cli";
import { assignHelp, hints } from "./guide";

type Report = { subject: string; body: string; outcome: "succeeded" | "failed" };
type Job = Worker & { name: string; project: string; creator?: string; result?: Report };
export type State = {
  runId?: string;
  links?: [string, string][];
  jobs: Record<string, Job>;
  box: Mailbox;
  assignment?: Assignment;
  seen: string[];
  guided?: string[];
  waiting?: string;
  waitingRequest?: string;
  continuations: number;
  escalated?: boolean;
  pending?: { report: Report; retry?: string; requestId?: string };
  done?: string;
};

export function empty(): State {
  return { jobs: {}, box: {}, seen: [], continuations: 0 };
}

const terminalStates = new Set(["failed", "succeeded", "abandoned", "stopped"]);
function inline(value: string) {
  const fence = "`".repeat(1 + Math.max(0, ...Array.from(value.matchAll(/`+/g), m => m[0].length)));
  return fence + " " + value.replace(/\s+/g, " ") + " " + fence;
}

const status = (alias: string, w: Job) => ({
  worker: "orca://workers/" + alias, name: w.name, project: w.project, checkoutAtLaunch: w.checkout, state: w.state,
  mode: w.mode, keptOpen: w.keptOpen, warning: w.warning,
  stage: w.stage, reason: w.reason, progress: w.progress, result: w.result,
});

function receiptId(result: unknown): string {
  if (isRecord(result)) {
    if (isRecord(result.lifecycle) && result.lifecycle.action === "rejected") {
      throw new OrcaError("Orca rejected this message.", undefined, false, true);
    }
    const id = result.messageId ?? (isRecord(result.message) ? result.message.id : undefined);
    if (typeof id === "string" && id) return id;
  }
  throw new Error("Missing Orca message receipt. Inspect your inbox before retrying.");
}

async function sendMessage(call: Call, args: string[]) {
  try {
    return receiptId(await call(args));
  } catch (error) {
    if (error instanceof OrcaError) {
      throw new OrcaError(error.message + " " + hints.sendFailure, error.requestId, error.retryAllowed, error.refused);
    }
    throw new Error(hints.sendFailure, { cause: error });
  }
}

function confirmed(receipt: unknown, a: Assignment, report: Report) {
  const lifecycle = isRecord(receipt) ? receipt.lifecycle : undefined;
  return isRecord(lifecycle) && lifecycle.taskId === a.taskId && lifecycle.dispatchId === a.dispatchId &&
    lifecycle.action === (report.outcome === "succeeded" ? "completed" : "failed");
}

function parse<T>(schema: { parse(input: unknown): T }, text: string) {
  return schema.parse(tryParseJson(text));
}

export class Control {
  readonly serial = new Serial();
  private targets = new Map<string, Target>();
  private firstLaunch = new Serial();

  constructor(
    private api: ExtensionAPI,
    readonly terminal: string,
    readonly cwd: string,
    readonly state: State,
    private save: () => Promise<void>,
  ) {}

  get scope() {
    const { runId, assignment } = this.state;
    return { terminal: this.terminal, runId: assignment?.runId ?? runId, dispatchId: assignment?.dispatchId, creatorDispatchId: assignment?.creatorDispatchId };
  }

  private owned() {
    const { jobs, assignment } = this.state;
    return Object.entries(jobs).filter(([, job]) => job.creator === assignment?.dispatchId);
  }

  get waitingForChildren() {
    return this.owned().some(([, w]) => !terminalStates.has(w.state));
  }

  async bind(call: Call, text: string) {
    const id = dispatchIdOf(text);
    const s = this.state;
    if (id && s.seen.includes(id)) return;
    if (s.assignment) throw new Error("An Orca assignment is already active.");
    const { assignment, task } = await accept(call, text, this.terminal, this.cwd);
    if (s.seen.includes(assignment.dispatchId)) return;
    s.assignment = assignment;
    s.seen.push(assignment.dispatchId);
    s.done = s.pending = s.waiting = s.waitingRequest = undefined;
    s.escalated = false;
    s.continuations = 0;
    this.targets.clear();
    await this.save();
    return { task, dispatch: assignment.dispatchId };
  }

  async active(call: Call) {
    const s = this.state;
    const a = s.assignment;
    if (!a) return;
    const phase = await verify(call, a, this.cwd);
    if (s.assignment !== a) return;
    if (phase === "active") return a;
    // A terminal state alone does not prove that our report landed.
    if (phase === "settled" && s.pending?.requestId) {
      const id = s.pending.requestId;
      const request = await call(["orchestration", "request-show", "--request", id, "--full"]);
      if (isRecord(request) && request.requestId === id && request.state === "completed" &&
          request.method === "orchestration.send" && confirmed(request.receipt, a, s.pending.report)) {
        s.done = a.dispatchId;
      }
    }
    s.assignment = s.pending = s.waiting = s.waitingRequest = undefined;
    this.targets.clear();
    await this.save();
  }

  private reports(d: Awaited<ReturnType<typeof receive>>, live = false) {
    const jobs = this.owned().map(([, job]) => job);
    const questions = new Map<typeof d.messages[number], Job>();
    for (const m of d.messages) {
      if (m.sender) continue;
      const { dispatchId, taskId, outcome } = m.payload ?? {};
      const report = m.type === "worker_done";
      const matches = jobs.filter(j => j.dispatchId &&
        (m.from === j.dispatchId || m.from === "dispatch:" + j.dispatchId || m.from === j.terminal) &&
        (!report || (j.dispatchId === dispatchId && j.taskId && j.taskId === taskId)));
      if (matches.length !== 1) continue;
      const [job] = matches;
      m.sender = job.name + " · " + job.project;
      if (report && (outcome === "failed" || outcome === "succeeded")) {
        job.result = { outcome, subject: m.subject ?? "", body: m.body ?? "" };
        if (live && !job.creator) m.hint = "settled";
      } else if (live && m.type === "question" && m.reply && !m.readOnly && !m.askerTold &&
                 (!m.questionStatus || m.questionStatus === "pending") &&
                 (!dispatchId || dispatchId === job.dispatchId) && (!taskId || taskId === job.taskId)) {
        questions.set(m, job);
      }
    }
    // A later report in the same delivery supersedes a worker's question.
    if (!live || this.state.waiting || this.state.pending) return;
    for (const [message, job] of questions) {
      if (!job.result && !terminalStates.has(job.state)) message.hint = job.creator ? "helperQuestion" : "question";
    }
    // A verified ACP message can be redelivered in a different batch or
    // envelope. Inbox history neither grants nor consumes these hints.
    for (const m of d.messages) {
      if (!m.hint) continue;
      const guided = this.state.guided ??= [];
      if (guided.includes(m.id)) delete m.hint;
      else guided.push(m.id);
    }
  }

  // Wait until turn end. The asker may still be busy during delivery and
  // a direct reply from the coordinator makes a hold unnecessary.
  async holdQuestions(call: Call): Promise<string | undefined> {
    const { runId, dispatchId } = this.scope;
    if (!runId || dispatchId) return;
    const mailbox = "run:" + runId;
    const fresh = Object.values(this.state.box).filter(x => x.mailbox === mailbox && typeof x.hold === "object");
    if (!fresh.length) return;
    const warning = "Orca could not confirm the hold. A worker question may still need your answer.";
    try {
      const result = await call(["orchestration", "inbox", "--terminal", mailbox, "--pending-questions", "--limit", "50", "--full"], 2_000);
      if (!isRecord(result) || !Array.isArray(result.messages) || result.cancelled || result.connectionLost) return warning;
      const pending = result.messages;
      const sends: { entry: Mailbox[string]; to: string }[] = [];
      for (const entry of fresh) {
        const q = entry.hold;
        delete entry.hold;
        if (!q || typeof q !== "object" || !this.owned().some(([, w]) => w.runId === runId &&
            w.dispatchId === q.dispatchId && w.taskId === q.taskId && !w.result && !terminalStates.has(w.state))) continue;
        const to = "dispatch:" + q.dispatchId;
        if (!pending.some(m => m.id === entry.id && m.type === "question" && m.run_id === runId &&
            m.from_handle === to && m.to_handle === mailbox && m.question_status === "pending" && !m.question_told)) continue;
        entry.hold = "uncertain";
        sends.push({ entry, to });
      }
      await this.save();
      if (!sends.length) return;
      const settled = await Promise.allSettled(sends.map(async ({ entry, to }) => {
        // Queuing a status can create a follow-up task if the worker has finished.
        receiptId(await call(["orchestration", "send", "--to", to, "--type", "status", "--delivery", "immediate",
          "--thread-id", entry.id, "--subject", "Asking the user", "--body", "Your coordinator is reviewing the question. End this turn. A reply will start a new turn."], 2_000));
        entry.hold = "sent";
      }));
      await this.save();
      if (settled.some(r => r.status === "rejected")) return warning;
    } catch {
      return warning;
    }
  }

  private async reconcileQuestion(call: Call) {
    const s = this.state;
    const id = s.waitingRequest;
    if (!id || !s.assignment) return;
    try {
      const request = await call(["orchestration", "request-show", "--request", id, "--full"], 2_000);
      if (isRecord(request) && request.requestId === id && request.state === "completed" &&
          (request.method === "orchestration.ask" || request.method === "orchestration.send")) {
        s.waiting = receiptId(request.receipt);
        s.waitingRequest = undefined;
      }
    } catch {
      // Keep the unresolved question pending. Other scoped mail is still readable.
    }
  }

  async deliver(call: Call, text: string) {
    const { runId, dispatchId } = this.scope;
    // A quick worker can send mail before worker-start returns. Its launch
    // needs serial for reservation, so wait outside that queue.
    if (!runId && !dispatchId) await this.firstLaunch.run(async () => {});
    return this.serial.run(async () => {
      const s = this.state;
      const scope = this.scope;
      const args = this.terminal.startsWith("term_") ? pointer(text, scope) : undefined;
      if ((!args && this.terminal.startsWith("term_")) || dispatchId !== scope.dispatchId || (runId && runId !== scope.runId) ||
          (s.assignment && !await this.active(call))) {
        throw new Error("No matching active Orca mailbox. No messages were checked.");
      }
      await this.reconcileQuestion(call);
      const d = args ? await receive(call, args, scope, s.box) : await chatMail(call, text, scope, s.box);
      if (s.waiting && answered(d, s.waiting)) s.waiting = undefined;
      this.reports(d, true);
      await this.save();
      return d;
    });
  }

  async update(call: Call, aliases = this.owned().map(([alias]) => alias)) {
    for (const alias of aliases) {
      const job = this.state.jobs[alias];
      if (!job || job.creator !== this.state.assignment?.dispatchId) throw new Error("Unknown worker in this session.");
      if (terminalStates.has(job.state)) continue;
      Object.assign(job, await refresh(call, job));
      if (!job.creator && job.runId) this.state.runId ??= job.runId;
    }
    await this.save();
  }

  async read(call: Call, path: string) {
    const s = this.state;
    if (path === "orca://projects") {
      const links = new Map(s.links);
      const available = await projects(call, links);
      if (links.size !== (s.links?.length ?? 0)) {
        s.links = [...links];
        await this.save();
      }
      this.targets = new Map(available.map(t => [t.assign, t]));
      const current = await currentTarget(call, available, this.cwd, s.assignment?.worktreeId);
      const rows = available.map(t => {
        const ambiguous = available.some(other => other.name === t.name && other.repoId !== t.repoId);
        const path = ambiguous && t.checkout !== t.path ? " · " + inline(t.path) : "";
        return (t === current ? "- [current] " : "- ") +
          inline(t.name) + " · " + inline(t.checkout) + path + " → " + inline(t.assign);
      });
      return rows.length ? rows.join("\n") + "\n\n" + assignHelp : "No local Orca checkouts available.";
    }
    if (s.assignment && !await this.active(call)) throw new Error("Orca assignment has ended.");
    if (path === "orca://me") {
      if (!s.assignment) return { state: s.done ? "completed" : "unassigned" };
      return { state: s.pending ? "completion pending" : s.waiting ? "waiting" : "active" };
    }
    if (path === "orca://inbox") {
      await this.reconcileQuestion(call);
      const d = await inbox(call, this.scope, s.box);
      this.reports(d);
      if (s.waiting && answered(d, s.waiting)) s.waiting = undefined;
      await this.save();
      return mailView(d);
    }
    const match = /^orca:\/\/workers(?:\/(w[1-9]\d*))?$/.exec(path);
    if (this.targets.has(path)) return assignHelp;
    if (!match) throw new Error("Unknown Orca resource. Read orca://projects to start.");
    const id = match[1];
    await this.update(call, id ? [id] : undefined);
    if (id) {
      const job = s.jobs[id];
      const result = status(id, job);
      if (job.state === "outcome_unknown" && !job.dispatchId && !job.requestId) {
        result.reason = "Saved state only. No tracking ID was returned. Check the launch in Orca.";
      }
      return result;
    }
    return this.owned().map(([key, job]) => {
      const w = status(key, job);
      const line = [w.name, w.project, w.checkoutAtLaunch && "started on " + w.checkoutAtLaunch, w.state, w.mode,
        w.result?.subject ?? w.reason ?? w.progress];
      return "- " + inline(w.worker) + " · " + line.filter((s): s is string => !!s).map(inline).join(" · ");
    }).join("\n") || "No assignments in this session.";
  }

  private async start(call: Call, path: string, content: string) {
    const job = parse(launchOptions(this.api.zod), content);
    if (!job.worktree && (job.baseBranch || job.displayName || job.comment || job.setup)) {
      throw new Error("baseBranch, displayName, comment and setup require worktree set to new-child.");
    }
    if (job.effort && !job.model) throw new Error("Orca requires model when setting effort.");
    const target = this.targets.get(path);
    if (!target) throw new Error("Read orca://projects and write directly to the listed /workers URL without adding a suffix.");
    const s = this.state;
    const creator = s.assignment?.dispatchId;
    const { alias, w } = await this.serial.run(async () => {
      if (s.pending || s.waiting || this.targets.get(path) !== target || s.assignment?.dispatchId !== creator)
        throw new Error("Assignment or target changed. Check the current task.");
      if (s.assignment && !await this.active(call)) throw new Error("Assignment inactive.");
      const alias = "w" + (Object.keys(s.jobs).length + 1);
      const w: Job = { name: job.name ?? job.taskTitle ?? alias, creator, project: target.name, state: "starting" };
      s.jobs[alias] = w;
      await this.save();
      return { alias, w };
    });
    try {
      const scopedCall: Call = (args, timeout) => {
        if (s.assignment?.dispatchId !== creator || s.pending || s.waiting) throw new Error("Assignment changed.");
        return call(args, timeout);
      };
      await launch(scopedCall, target, job, { creator, runId: s.assignment?.runId ?? s.runId, save: this.save }, patch => {
        Object.assign(w, patch);
        if (!creator && w.runId) s.runId = w.runId;
      });
    } catch (error) {
      if (w.state === "starting" || (error instanceof OrcaError && error.refused)) w.state = "failed";
      w.reason = error instanceof Error ? error.message : "Orca launch failed.";
    }
    await this.save();
    // A very fast worker may have reported before worker-start returned.
    const receipt = status(alias, w);
    if (w.result || w.state === "succeeded" || (w.state === "failed" && w.stage === "settled")) {
      return { ...receipt, next: creator ? undefined : hints.settled };
    }
    if (w.state === "dispatched" || w.state === "unsupervised") {
      return { ...receipt, message: receipt.worker + "/message", next: hints.start };
    }
    return { ...receipt, next: terminalStates.has(w.state) ? hints.failed : hints.unknown };
  }

  async write(call: Call, path: string, content: string) {
    if (!content.trim() || content.includes("\0")) throw new Error("Expected non-empty Orca content.");
    if (path.startsWith("orca://projects/")) {
      // Only the first assignment may need to create a Run. Later launches are independent.
      const start = () => this.start(call, path, content);
      if (this.state.runId || this.state.assignment) return start();
      const first = await this.firstLaunch.run(async () => this.state.runId ? undefined : start());
      return first ?? start();
    }
    return this.serial.run(() => this.message(call, path, content));
  }

  private async message(call: Call, path: string, content: string) {
    const s = this.state;
    const prior = s.assignment;
    const a = await this.active(call);
    if (prior && !a) throw new Error("The Orca assignment has ended.");
    if (s.pending && path !== "orca://me/done") throw new Error("Resolve the pending completion first.");
    const worker = /^orca:\/\/workers\/(w[1-9]\d*)\/message$/.exec(path);
    const reply = /^orca:\/\/messages\/(m[1-9]\d*)\/reply$/.exec(path);
    if (worker) {
      await this.update(call, [worker[1]]);
      const job = s.jobs[worker[1]];
      if (!job?.dispatchId || job.creator !== a?.dispatchId || !["dispatched", "unsupervised"].includes(job.state)) throw new Error("No active worker at this address.");
      await sendMessage(call, ["orchestration", "send", "--to", "dispatch:" + job.dispatchId, "--type", "handoff", "--delivery", "immediate",
        "--subject", "Follow-up", "--body=" + content]);
      return { sent: true };
    }
    if (reply) {
      const id = replyId(s.box, reply[1], this.scope);
      if (s.box[reply[1]].mailbox === this.terminal) await verifyChat(call, this.terminal);
      await sendMessage(call, ["orchestration", "reply", "--id", id, "--body=" + content]);
      return { replied: true };
    }
    if (!a) {
      if (s.done && path === "orca://me/done") return { confirmed: true, alreadySubmitted: true };
      throw new Error("No active Orca assignment.");
    }
    if (s.waiting) throw new Error("Wait for the coordinator's reply.");
    const from = a.sessionId ? [] : ["--from", a.terminal];
    const ids = ["--task-id", a.taskId, "--dispatch-id", a.dispatchId];
    switch (path) {
      case "orca://me/progress":
        await call(["orchestration", "task-update", ...from, "--note=" + content]);
        return { recorded: true };
      case "orca://me/ask":
      case "orca://me/blocked": {
        s.waiting = "unconfirmed";
        await this.save();
        try {
          s.waiting = await sendMessage(call, path.endsWith("/ask")
            ? ["orchestration", "ask", ...from, "--question=" + content]
            : ["orchestration", "send", ...from, ...ids, "--type", "escalation", "--subject", "Blocked", "--body=" + content]);
        } catch (error) {
          if (error instanceof OrcaError) {
            if (error.refused) s.waiting = undefined;
            else s.waitingRequest = error.requestId;
          }
          await this.save();
          throw error;
        }
        await this.save();
        return { sent: true, next: "End your turn. The answer arrives automatically." };
      }
      case "orca://me/done": {
        if (this.waitingForChildren) await this.update(call);
        if (this.waitingForChildren) throw new Error("Wait for all helpers to settle before reporting.");
        const z = this.api.zod;
        const report = parse(z.object({
          outcome: z.enum(["succeeded", "failed"]), subject: z.string().trim().min(1).max(200),
          body: z.string().trim().min(1).max(64_000),
        }).strict(), content);
        if (s.pending && JSON.stringify(s.pending.report) !== JSON.stringify(report)) {
          throw new Error("Only the original pending report can be reconciled.");
        }
        const retry = s.pending?.retry;
        if (s.pending && !retry) throw new Error("Completion is unconfirmed. Do not send again. Check orca://me.");
        if (retry) {
          const check = await call(["orchestration", "request-show", "--request", retry, "--full"]);
          if (!isRecord(check) || check.requestId !== retry || check.method !== "orchestration.send" ||
              !["completed", "pending"].includes(String(check.state))) throw new Error("Orca could not reconcile the receipt.");
        }
        s.pending = { report, requestId: retry };
        await this.save();
        try {
          const receipt = await call(["orchestration", "send", ...from, ...ids, "--type", "worker_done", "--full",
            "--outcome", report.outcome, "--subject=" + report.subject, "--body=" + report.body,
            ...(retry ? ["--retry-request", retry] : [])], 150_000);
          if (!confirmed(receipt, a, report)) {
            throw new Error("Orca did not confirm this report. Review the assignment before continuing.");
          }
        } catch (error) {
          if (error instanceof OrcaError) {
            s.pending.requestId = error.requestId ?? retry;
            if (error.retryAllowed) s.pending.retry = error.requestId;
            if (error.refused) s.pending = undefined;
          }
          await this.save();
          throw error;
        }
        s.done = a.dispatchId;
        s.pending = s.assignment = undefined;
        this.targets.clear();
        await this.save();
        return { confirmed: true, next: "End this turn." };
      }
      default: throw new Error("Unsupported Orca action.");
    }
  }

  async stop(call: Call) {
    const s = this.state;
    if (!s.assignment || s.waiting || s.pending || s.escalated || !await this.active(call)) return;
    if (this.waitingForChildren) await this.update(call);
    if (this.waitingForChildren) return;
    if (s.continuations < 2) {
      s.continuations++;
      await this.save();
      return { continue: true, additionalContext: "Your Orca assignment is active. Continue it, submit orca://me/done, or use orca://me/ask or orca://me/blocked if you need help." };
    }
    s.escalated = true;
    await this.save();
    await this.message(call, "orca://me/blocked", "The worker stopped without a report after two reminders. Please advise.");
  }
}
