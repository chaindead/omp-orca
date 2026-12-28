import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { identity } from "./identity";
import type { Call } from "./cli";

/** Persistent binding only. The task text belongs in the conversation. */
export type Assignment = {
  runId: string;
  taskId: string;
  dispatchId: string;
  terminal: string;
  sessionId?: string;
  paneKey: string;
  worktreeId: string;
  incarnation?: string;
  creatorDispatchId?: string;
};

const lead = "Please carry out this task from my Orca coordinator by following the brief I pasted below.";
const prefix = "You are working inside Orca, a multi-agent IDE. You are a dispatched worker.";
const pointer = "You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running ";

function unwrap(text: string) {
  let value = text.trimStart();
  if (value.startsWith(lead)) value = value.slice(lead.length).trimStart();
  return value.replace(/^<pasted_content\b[^>]{0,64}>\s*/, "");
}

export function isAssignment(text: string) {
  const value = unwrap(text);
  return value.startsWith(prefix) || value.startsWith(pointer);
}

// Terminal input is editable. Extract only a candidate ID, never execute a pasted
// command or pass its body to the model. The first marker ends the header.
function envelope(text: string) {
  const value = unwrap(text);
  if (value.startsWith(pointer)) {
    const match = /^`?orca(?:-dev|-ide)?\s+orchestration\s+brief\s+--dispatch\s+(ctx_[\w-]+)`?(?:,\s+then follow it\.?)?\s*(?:<\/pasted_content>\s*)?$/.exec(value.slice(pointer.length));
    if (match) return { dispatchId: match[1] };
  }
  if (!value.startsWith(prefix)) return;
  const marker = /^[ \t]*=== TASK ===[ \t]*(?:\r\n?|\n)/m.exec(value);
  if (!marker) return;
  const header = value.slice(0, marker.index);
  const taskId = /Your task ID is:\s+(task_[\w-]+)\s/.exec(header)?.[1];
  const terminal = /orchestration send --from\s+((?:term_|orca_session_id:)[\w-]+)\s/.exec(header)?.[1];
  const ids = /--task-id\s+(task_[\w-]+)\s+--dispatch-id\s+(ctx_[\w-]+)\s/.exec(header);
  if (!terminal || !taskId || ids?.[1] !== taskId) return;
  for (const [, sender, task, dispatch] of header.matchAll(
    /(?:--from|--terminal|Your Orca session ID is:)\s+((?:term_|orca_session_id:|structworker_)[\w-]+)|(?:--task-id|Your task ID is:)\s+(task_[\w-]+)|--dispatch-id\s+(ctx_[\w-]+)/g,
  )) {
    if ((sender && sender !== terminal) || (task && task !== taskId) || (dispatch && dispatch !== ids[2])) return;
  }
  return { dispatchId: ids[2], taskId, terminal, task: value.slice(marker.index + marker[0].length) };
}

export function dispatchIdOf(text: string) {
  return envelope(text)?.dispatchId;
}

type Status = "active" | "settled" | "revoked";

// Orca's stable pane identity is the UUID leaf. Moving it to another tab
// changes the prefix. Legacy non-UUID keys can only match by exact equality.
const panePattern = /^[^:]+:([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;

async function observe(
  call: Call, dispatchId: string, terminal: string, cwd: string, prior?: Assignment,
): Promise<{ state: "active"; assignment: Assignment } | { state: "revoked" | "settled" }> {
  const local = identity();
  const sessionId = local.terminal === terminal ? local.sessionId : undefined;
  if (!/^ctx_[\w-]+$/.test(dispatchId) || (!sessionId && !/^term_[\w-]+$/.test(terminal))) throw Error("Invalid Orca identity.");
  if (prior && prior.sessionId !== sessionId) return { state: "revoked" };
  const { dispatch: d, worker, observation, terminal: pane, handedOnTo } =
    await call(["orchestration", "worker-show", "--dispatch", dispatchId, "--full"]);
  if (d?.id !== dispatchId || worker?.dispatchId !== dispatchId || typeof d.runId !== "string" ||
    !d.runId || typeof d.taskId !== "string" || !/^task_[\w-]+$/.test(d.taskId)) {
    throw Error("Orca did not identify this dispatch.");
  }
  if (prior && (prior.runId !== d.runId || prior.taskId !== d.taskId)) return { state: "revoked" };
  if (["stopping", "stop_unknown", "stopped", "abandoned"].includes(worker.state)) return { state: "revoked" };
  if (d.status === "completed" || d.status === "failed") {
    const outcome = d.status === "completed" ? "succeeded" : "failed";
    return { state: worker.stage === "settled" && worker.state === outcome ? "settled" : "revoked" };
  }
  if (d.capabilityRevokedAt || d.status === "circuit_broken" || d.followedBy || handedOnTo || observation?.addressable === false ||
    observation?.status === "identity_changed" || observation?.status === "exited") return { state: "revoked" };

  // worker-start can wait for the first model turn before marking a dispatch
  // ready. Verify the actual process while pending instead of waiting for ready.
  const pending = d.status === "pending" && ["starting", "start_unknown"].includes(worker.state);
  if (!pending && !(d.status === "dispatched" && ["ready", "unsupervised"].includes(worker.state))) {
    throw Error("Orca has not confirmed the assignment state.");
  }
  if (d.assigneeHandle !== terminal || worker.agentTerminalHandle !== terminal ||
    (d.hostScope && d.hostScope.kind !== "local")) return { state: "revoked" };
  if (observation?.exactWorker !== true || observation.status !== "live") throw Error("Orca could not verify the live worker.");
  const binding = { runId: d.runId, taskId: d.taskId, dispatchId, terminal, creatorDispatchId: d.creatorDispatchId ?? undefined };
  if (prior && prior.creatorDispatchId !== binding.creatorDispatchId) return { state: "revoked" };

  if (sessionId) {
    // Chat has no live terminal projection. Its resource handle, process
    // incarnation and --from session address are three distinct identities.
    const managed = terminal.startsWith("structworker_");
    const paneKey = d.assigneePaneKey ?? local.pane!;
    const incarnation = d.processIncarnation ?? undefined;
    if (pane ||
        (managed && (!d.assigneePaneKey || !worker.worktreeId || incarnation !== "structured:" + sessionId)) ||
        (prior && (prior.paneKey !== paneKey || prior.incarnation !== incarnation))) return { state: "revoked" };
    const [{ caller }, { worktree }] = await Promise.all([call(["status"]), call(["worktree", "current"])]);
    if (caller?.live !== true || !worktree?.id || !worktree.path || !isAbsolute(worktree.path)) {
      throw Error("Orca could not verify the live Chat and checkout.");
    }
    if (caller.orcaSessionId !== local.pane || worktree.hostId !== "local" ||
        (worker.worktreeId && worker.worktreeId !== worktree.id) || (prior && prior.worktreeId !== worktree.id) ||
        realpathSync(cwd) !== realpathSync(worktree.path)) return { state: "revoked" };
    return { state: "active", assignment: { ...binding, sessionId, paneKey, incarnation, worktreeId: worktree.id } };
  }

  if (!pane?.tabId || !pane.leafId ||
    !pane.worktreeId || !pane.worktreePath || !isAbsolute(pane.worktreePath) || pane.connected === false) {
    throw Error("Orca could not verify the live terminal and checkout.");
  }

  const paneKey = `${pane.tabId}:${pane.leafId}`;
  const samePane = (key: string) => key === paneKey || panePattern.exec(key)?.[1] === pane.leafId;
  if (process.env.ORCA_TERMINAL_HANDLE === terminal) {
    for (const key of [process.env.ORCA_AGENT_PANE, process.env.ORCA_PANE_KEY]) {
      if (key && panePattern.test(key) && !samePane(key)) return { state: "revoked" };
    }
  }
  // pi-utils.resolveEquivalentPath falls back to lexical comparison when a
  // path disappears. A missing checkout must fail this identity check.
  if (pane.handle !== terminal || (d.assigneePaneKey && !samePane(d.assigneePaneKey)) ||
    (worker.worktreeId && worker.worktreeId !== pane.worktreeId) ||
    realpathSync(cwd) !== realpathSync(pane.worktreePath)) return { state: "revoked" };
  const incarnation = d.processIncarnation ?? pane.incarnationId ?? undefined;
  if (prior && (!samePane(prior.paneKey) || prior.worktreeId !== pane.worktreeId || prior.incarnation !== incarnation)) {
    return { state: "revoked" };
  }
  return {
    state: "active",
    assignment: { ...binding, paneKey, worktreeId: pane.worktreeId, incarnation },
  };
}

export async function verify(call: Call, assignment: Assignment, cwd: string): Promise<Status> {
  return (await observe(call, assignment.dispatchId, assignment.terminal, cwd, assignment)).state;
}

export async function accept(call: Call, text: string, terminal: string, cwd: string) {
  const candidate = envelope(text);
  const local = identity();
  const sender = local.sessionId && local.terminal === terminal ? local.pane : terminal;
  if (!candidate || (candidate.terminal && candidate.terminal !== sender)) throw Error("Invalid Orca assignment envelope.");
  const result = await observe(call, candidate.dispatchId, terminal, cwd);
  if (result.state !== "active") throw Error("This Orca assignment is no longer active here.");
  const { assignment } = result;
  if (candidate.taskId && candidate.taskId !== assignment.taskId) throw Error("Orca task ID changed.");
  // Read this one dispatch instead of listing every task in its Run. This also
  // acknowledges retrieval for Orca's short brief pointer on Windows.
  const brief = await call(["orchestration", "brief", "--dispatch", assignment.dispatchId, "--full"]);
  const canonical = typeof brief?.preamble === "string" && envelope(brief.preamble);
  if (!canonical || brief.dispatchId !== assignment.dispatchId || brief.taskId !== assignment.taskId ||
    canonical.terminal !== sender || canonical.dispatchId !== assignment.dispatchId ||
    canonical.taskId !== assignment.taskId || !canonical.task?.trim()) throw Error("Orca returned an inconsistent brief.");
  if (await verify(call, assignment, cwd) !== "active") throw Error("Orca assignment changed during delivery.");
  return { assignment, task: canonical.task };
}
