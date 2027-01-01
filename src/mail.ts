import { jsx } from "@oh-my-pi/pi-tui";
import { isRecord, sanitizeText, tryParseJson } from "@oh-my-pi/pi-utils";

import type { Call } from "./cli";
import { hints } from "./guide";
import { encode } from "./view";
export type Scope = { terminal: string; runId?: string; dispatchId?: string; creatorDispatchId?: string };
type Question = { dispatchId: string; taskId: string };
export type Mailbox = Record<string, { mailbox: string; id: string; hold?: Question | "sent" | "uncertain" }>;
type Message = {
  id: string; type: string; from: string; sender?: string; subject?: string; body?: string;
  threadId?: string; reply?: string; readOnly?: boolean; handled?: boolean; questionStatus?: string;
  payload?: Record<string, unknown>; askerTold?: string;
  hint?: "question" | "helperQuestion" | "settled";
};
export type Delivery = { messages: Message[]; next?: string; partial?: boolean };

// Terminal notifications are editable. Never execute their text or use them to select a mailbox.
const notice = /^You have [1-9]\d* orchestration messages?\. Run `(?:orca|orca-dev|orca-ide) orchestration check(?: (--run|--dispatch) ([\w.-]+))? --terminal (term_[\w-]+)`\.$/;
const chatPointer = /^You have ([1-9]\d*) orchestration messages? \((\w[\w.-]*(?:, \w[\w.-]*)*)\)\. Run `(?:orca|orca-dev|orca-ide) orchestration check(?: (--run|--dispatch) ([\w.-]+))?`\.$/;
const inboxLimit = 50;
const chatBatch = /^\[Orca: ([1-9]\d*) messages, oldest first; a later message from the same sender may supersede an earlier one\.\]\n\n/;
const chatHeader = /^──── From: (.+?)(?: \[(?:URGENT|HIGH)\])? \((\w+)\) ────\nSubject: /;
const chatFooter = "\n" + "─".repeat(60);

// Recognize this terminal's notice even before the first launch binds its Run.
export function isNotice(text: string, terminal: string) {
  return notice.exec(text.trim())?.[3] === terminal;
}

export function isChatMail(text: string) {
  const body = text.trim().replaceAll("\r\n", "\n");
  return chatPointer.test(body) || chatHeader.test(body.replace(chatBatch, "")) && body.includes(chatFooter);
}

// Redact even truncated ACP frames and stale terminal wake-ups on replay.
// Only the stricter parsers above are allowed to initiate mail delivery.
export function looksLikeMail(text: string) {
  const body = text.trimStart();
  return /^(?:──── From: |\[Orca: \d+ messages, oldest first|You have \d+ orchestration messages?\b)/.test(body);
}

// A direct handoff to a bot can start a fresh Chat with no Run.
// Only the local ACP host can supply this address. Never take it from a frame.
function directAddress(scope: Scope) {
  if (!scope.dispatchId && /^orca_session_id:[\w-]{8,128}$/.test(scope.terminal)) return scope.terminal;
}

export async function verifyChat(call: Call, terminal: string) {
  const { caller } = await call(["status"]);
  if (caller?.live !== true || caller.orcaSessionId !== terminal) throw Error("Cannot verify the active Orca Chat.");
}

function address(scope: Scope) {
  if (!scope.terminal) return;
  if (scope.dispatchId) return "dispatch:" + scope.dispatchId;
  if (scope.runId) return "run:" + scope.runId;
  return directAddress(scope);
}

function checkArgs(scope: Scope) {
  const id = scope.dispatchId || scope.runId;
  if (!scope.terminal || !id) return;
  return ["orchestration", "check", scope.dispatchId ? "--dispatch" : "--run", id, "--full"];
}

export function pointer(text: string, scope: Scope): string[] | undefined {
  const match = notice.exec(text.trim());
  if (!match || match[3] !== scope.terminal) return;
  // Omitting --terminal lets Orca verify its implicit terminal and pane evidence.
  const args = checkArgs(scope);
  if (!args || (match[1] && (match[1] !== args[2] || match[2] !== args[3]))) return;
  return args;
}

export function replyId(box: Mailbox, alias: string, scope?: Scope): string {
  const entry = Object.hasOwn(box, alias) && /^m[1-9]\d*$/.test(alias) && box[alias];
  if (!entry || typeof entry.id !== "string" || !/^\w[\w.-]*$/.test(entry.id) || !entry.mailbox ||
      (scope && entry.mailbox !== address(scope) && entry.mailbox !== directAddress(scope))) {
    throw new Error("Unknown message in this mailbox. Read orca://inbox for reply URLs.");
  }
  return entry.id;
}

// Orca 1.4 sends these notices with the same sender, subject and thread
// as a real answer. The original question can still receive a human reply.
function automaticNotice(m: Message) {
  if (m.type !== "status" || m.subject !== "Re: Question" || !m.from.startsWith("run:")) return;
  if (m.body?.startsWith("Your coordinator stopped without answering your question") ||
      m.body?.startsWith("Your coordinator's turn ended without an answer to your question; it may be asking the user."))
    return "No coordinator answer has arrived. Wait for a reply.";
  if (m.body?.startsWith("Your question was removed before your coordinator read it."))
    return "Orca removed the question before delivery. The decision is still pending.";
  if (m.body?.startsWith("No one coordinates Run " + m.from.slice(4) + " now, so no one will read your question."))
    return "The Run has no coordinator. The decision is still pending.";
}

export function answered(delivery: Delivery, messageId: string) {
  // Orca strips reply_to even with --full. A status such as "Asking the user"
  // can share the thread ID while the question is still open. Replies to
  // escalations may use a terminal handle instead of the coordinator address.
  return delivery.messages.some(m => {
    if (m.readOnly || m.type !== "status" || m.threadId !== messageId) return false;
    if (m.subject === "Re: Question") return m.sender === "Coordinator" && !automaticNotice(m);
    return m.subject === "Re: Blocked" && (m.sender === "Coordinator" || (!m.sender && /^(?:term_|structworker_|orca_session_id:)/.test(m.from)));
  });
}

function text(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function parseMessage(row: unknown, mailbox: string, scope: Scope): Message {
  if (!isRecord(row) || typeof row.id !== "string" || !/^\w[\w.-]*$/.test(row.id) ||
      typeof row.from_handle !== "string" || typeof row.type !== "string" || row.to_handle !== mailbox ||
      (row.run_id && scope.runId && row.run_id !== scope.runId)) {
    throw new Error("Unexpected Orca message or recipient. Inspect the scoped inbox.");
  }
  const payload = typeof row.payload === "string" ? tryParseJson(row.payload) : row.payload;
  const coordinator = scope.dispatchId && scope.runId && (row.from_handle === "run:" + scope.runId ||
    scope.creatorDispatchId && row.from_handle === "dispatch:" + scope.creatorDispatchId);
  return {
    id: row.id, type: row.type, from: row.from_handle,
    sender: coordinator ? "Coordinator" : undefined,
    subject: text(row.subject), body: text(row.body), threadId: text(row.thread_id),
    payload: isRecord(payload) ? payload : undefined,
    // Orca refuses replies to finished reports. Starting follow-up work is a separate action.
    readOnly: row.type === "worker_done" || !!row.follow_up ||
      row.delivery_contract === "legacy_direct" || row.delivery_contract === "audit_only" ||
      row.from_handle.startsWith("orca:") || row.from_handle === "orca-bg-wake" ||
      (row.type === "handoff" && row.from_handle.startsWith("plugin:")) || undefined,
    handled: row.read == null ? undefined : row.read === 1,
    questionStatus: text(row.question_status), askerTold: text(row.question_told),
  };
}

// ACP exposes only rendered text to OMP. Match it against the real, scoped
// inbox before projecting anything or granting a reply URL.
function matchesChatFrame(frame: string, m: Message, rawPayload: unknown, direct?: string) {
  const header = chatHeader.exec(frame);
  if (!header || header[2] !== m.type ||
      (header[1] !== m.from && header[1] !== m.from.toUpperCase() + " (" + m.from + ")")) return false;
  const content = [m.subject ?? "", ...(m.body ? [m.body] : [])].join("\n").replaceAll("\r\n", "\n");
  const prefix = header[0] + content;
  if (!frame.startsWith(prefix)) return false;
  const tail = frame.slice(prefix.length);
  const payload = m.payload ? "\n[Payload: " + (text(rawPayload) ?? JSON.stringify(m.payload)) + "]" : "";
  if (m.type === "status" && isRecord(m.payload?.botRequest)) {
    return tail === payload + "\n[For your information: there is nothing to answer]";
  }
  if (m.type === "status" && isRecord(m.payload?.botAnswer)) {
    // Orca renders an answer card instead of the usual reply command.
    return tail === payload + "\n[This answers your request, so don't acknowledge it; reply to " + m.id + " only if it asks you something]";
  }
  const hint = /\n\[Reply: (?:orca|orca-dev|orca-ide) orchestration reply --id (\w[\w.-]*)(?: --from (orca_session_id:[\w-]+))? --body '\.\.\.'\]$/.exec(tail);
  if (hint ? hint[1] !== m.id || hint[2] !== direct : !m.readOnly) return false;
  const metadata = hint ? tail.slice(0, hint.index) : tail;
  if (m.payload) {
    if (!metadata.startsWith(payload)) return false;
    return m.readOnly || metadata === payload;
  }
  return !metadata || (m.readOnly && metadata.startsWith("\n["));
}

class MissingFrame extends Error {}

async function fetchMail(call: Call, args: string[]) {
  const result = await call(args);
  if (!isRecord(result) || !Array.isArray(result.messages) || result.cancelled || result.connectionLost) {
    throw new Error("Orca delivery uncertain. Review orca://inbox before retrying.");
  }
  return { messages: result.messages, next: text(result.next) };
}

// Orca leaves pointer deliveries unread. Older releases only support the
// inbox page. A newer CLI can also verify an ID pushed off that page.
async function pointedMessages(call: Call, mailbox: string, page: unknown[], ids: string[]) {
  const rows = [];
  for (const id of ids) {
    let matches = page.filter(row => isRecord(row) && row.id === id);
    if (!matches.length && page.length === inboxLimit) {
      matches = (await fetchMail(call, ["orchestration", "inbox", "--terminal", mailbox, "--id", id, "--full"])).messages;
    }
    const row = matches[0];
    if (matches.length !== 1 || !isRecord(row) || row.id !== id || row.read !== 0) {
      throw Error("Could not verify this chat pointer. Read orca://inbox.");
    }
    rows.push(row);
  }
  return rows;
}

async function load(call: Call, args: string[], scope: Scope, box: Mailbox,
  { frames, ids }: { frames?: string[]; ids?: string[] } = {}): Promise<Delivery> {
  const mailbox = address(scope);
  if (!mailbox) return { messages: [] };
  const direct = mailbox === scope.terminal ? mailbox : undefined;
  if (direct) await verifyChat(call, direct);
  const result = await fetchMail(call, args);
  const source = ids ? await pointedMessages(call, mailbox, result.messages, ids) : result.messages;
  // Direct mail carries the sender's Run, or run_unbound. Only the live
  // recipient and current delivery contract authorize this Chat.
  const raw = direct ? source.filter(row => isRecord(row) && row.to_handle === direct &&
    typeof row.run_id === "string" && /^run_[\w-]+$/.test(row.run_id) &&
    row.delivery_contract === "current_delivery" && row.type !== "worker_done") : source;
  if (ids && raw.length !== ids.length) throw Error("Could not verify this chat pointer. Read orca://inbox.");
  const rows = raw.map(row => parseMessage(row, mailbox, scope));
  const messages = frames ? frames.map(frame => {
    const matches = rows.filter((m, i) => matchesChatFrame(frame, m, raw[i].payload, direct));
    if (!matches.length) throw new MissingFrame("Could not verify this chat message. Read orca://inbox.");
    if (matches.length !== 1) throw Error("Ambiguous Orca chat message.");
    return matches[0];
  }) : rows;
  if (frames && new Set(messages.map(m => m.id)).size !== messages.length) throw Error("Duplicate Orca chat message.");
  const aliases = new Map(Object.entries(box).filter(([, m]) => m.mailbox === mailbox).map(([k, m]) => [m.id, k]));
  let index = Object.keys(box).length;
  for (const m of messages) {
    // Orca retains the original type and outcome on rejected reports.
    // Do not count them as completions or quote the internal rejection.
    if (m.payload?._orcaLifecycleRejection) {
      m.type = "status";
      m.subject = "Orca rejected this update";
      m.body = "Check the worker state in Orca. No completion was confirmed.";
      m.readOnly = true;
      delete m.payload;
      continue;
    }
    // Orca reserves these IDs for lifecycle notices. Verify the original
    // ACP frame first, then discard CLI instructions and copied worker output.
    if ((m.type === "status" || m.type === "escalation") && /^msg_(?:stop|rest|chaterr|followup|unlinked)_/.test(m.id)) {
      const { stopReason, closedBy } = m.payload ?? {};
      m.payload = { stopReason, closedBy };
      m.readOnly = true;
      if (stopReason === "finished" && !closedBy) {
        m.type = "status";
        m.subject = "Worker turn ended without a report";
        m.body = "A question or helper may still be pending. Answer any open question via its original reply URL when ready. Do not retry.";
      } else {
        m.body = "Check the worker in Orca. Do not restart it without permission.";
      }
    }
    if (m.type === "status" && (typeof m.payload?.botRequestNotice === "string" || isRecord(m.payload?.botRequest))) m.readOnly = true;
    if (m.readOnly || automaticNotice(m)) continue;
    // A worker reports through /me. Clarifications and coordinator status
    // do not need a second route for acknowledging them.
    if (scope.dispatchId && (m.type === "status" || m.type === "handoff")) continue;
    while (Object.hasOwn(box, "m" + (index + 1))) index++;
    const alias = aliases.get(m.id) ?? "m" + (++index);
    aliases.set(m.id, alias);
    box[alias] ??= { mailbox, id: m.id };
    // History is inspect-only. Record only newly delivered Run questions
    // so the coordinator can check for unanswered ones at the end of its turn.
    if ((frames || args[1] === "check") && !direct && !scope.dispatchId && m.type === "question" && m.threadId === m.id &&
        !m.askerTold && (!m.questionStatus || m.questionStatus === "pending")) {
      const { dispatchId, taskId } = m.payload ?? {};
      if (typeof dispatchId === "string" && typeof taskId === "string" && m.from === "dispatch:" + dispatchId) {
        box[alias].hold ??= { dispatchId, taskId };
      }
    }
    m.reply = "orca://messages/" + alias + "/reply";
  }
  return { messages, next: result.next };
}

export async function receive(call: Call, args: string[], scope: Scope, box: Mailbox) {
  const expected = checkArgs(scope);
  if (!expected || args.length !== expected.length || expected.some((v, i) => args[i] !== v)) {
    throw new Error("Orca mailbox changed. Review orca://inbox.");
  }
  return load(call, expected, scope, box);
}

function inboxArgs(mailbox: string) {
  return ["orchestration", "inbox", "--terminal", mailbox, "--limit", String(inboxLimit), "--full"];
}

export async function inbox(call: Call, scope: Scope, box: Mailbox): Promise<Delivery> {
  const mailbox = address(scope);
  if (!mailbox) return { messages: [] };
  const delivery = await load(call, inboxArgs(mailbox), scope, box);
  // Launching a worker moves new mail to the Run. The original request
  // remains in this same Chat's inbox, including its reply address.
  const direct = directAddress(scope);
  if (direct && scope.runId) {
    try {
      const prior = await load(call, inboxArgs(direct), { terminal: direct }, box);
      delivery.messages.push(...prior.messages);
      delivery.next ??= prior.next;
    } catch {
      delivery.partial = true;
    }
  }
  return delivery;
}

export async function chatMail(call: Call, text: string, scope: Scope, box: Mailbox): Promise<Delivery> {
  const mailbox = address(scope);
  if (!mailbox || !/^(?:orca_session_id:|structworker_)[\w.-]+$/.test(scope.terminal)) {
    throw Error("No matching Orca chat mailbox.");
  }
  const body = text.trim().replaceAll("\r\n", "\n");
  const pointer = chatPointer.exec(body);
  if (pointer) {
    const ids = pointer[2].split(", ");
    if (Number(pointer[1]) !== ids.length || new Set(ids).size !== ids.length) throw Error("Invalid Orca chat pointer.");
    if (!pointer[3]) {
      // An unscoped check could consume unrelated mail, including a newly bound Run.
      const direct = directAddress(scope);
      if (!direct || ids.length > inboxLimit) throw Error("Invalid Orca chat pointer.");
      return load(call, inboxArgs(direct), { terminal: direct }, box, { ids });
    }
    const args = checkArgs(scope);
    if (!args || pointer[3] !== args[2] || pointer[4] !== args[3]) throw Error("Invalid Orca chat pointer.");
    return receive(call, args, scope, box);
  }
  const count = Number(chatBatch.exec(body)?.[1] ?? 1);
  const frames = body.replace(chatBatch, "").split(chatFooter);
  const trailer = frames.pop()!;
  if (frames.length !== count || !trailer.split("\n").every(line => !line || /^\[(?:Agent mail\. |Orca: ).+\]$/.test(line))) {
    throw Error("Invalid Orca chat envelope.");
  }
  const batch = frames.map(frame => frame.trimStart());
  try {
    return await load(call, inboxArgs(mailbox), scope, box, { frames: batch });
  } catch (error) {
    // The first worker can bind a Run while a direct Chat message is
    // already in flight. Verify the entire batch in one mailbox.
    const direct = directAddress(scope);
    if (!(error instanceof MissingFrame) || !scope.runId || !direct) throw error;
    return load(call, inboxArgs(direct), { terminal: direct }, box, { frames: batch });
  }
}

function botGuidance(m: Message) {
  if (!m.reply) return;
  if (isRecord(m.payload?.botAnswer)) return "Reply only if the answer asks a question.";
  if (!isRecord(m.payload?.botRequest)) return;
  if (m.questionStatus && m.questionStatus !== "pending") return;
  return m.type === "question" ? "If unanswered, use the reply URL to answer this question before ending the turn."
    : "Use the reply URL to answer the requesting agent.";
}

// Keep routing identifiers and CLI hints in the expanded UI.
export function mailView(delivery: Delivery, live = true) {
  const messages = delivery.messages.map(m => {
    const body = automaticNotice(m);
    if (body) return { from: "Orca", type: "status", readOnly: true, body };
    return {
      from: m.sender, type: m.type, subject: m.subject, body: m.body, reply: m.reply,
      guidance: botGuidance(m) ?? (live && m.hint && !m.payload?.botRequest && !m.payload?.botAnswer
        ? hints[m.hint] : undefined),
      readOnly: m.readOnly, handled: m.handled, questionStatus: m.questionStatus, askerTold: m.askerTold,
      outcome: text(m.payload?.outcome), stopReason: text(m.payload?.stopReason), closedBy: text(m.payload?.closedBy),
    };
  });
  const next = delivery.partial ? "Run mail only. Direct Chat history is unavailable."
    : delivery.next ? "Review the Orca delivery notice and orca://inbox." : undefined;
  return { messages, next };
}

export function projectMail(delivery: Delivery, live = true): string {
  return encode(mailView(delivery, live));
}

export function renderMail(delivery: Delivery, expanded: boolean) {
  const { messages } = delivery;
  const heading = (m?: Message) => "[System event] Inbox" + (m?.sender ? " from " + m.sender : "");
  if (!expanded) {
    return jsx("text", {
      wrap: "none", truncate: "end",
      spans: [{ t: heading(messages[0]), s: "customMessageLabel strong" },
        { t: messages.length > 1 ? " +" + (messages.length - 1) : "", s: "muted" }],
    });
  }
  const line = (value: string, style?: string) =>
    jsx("text", { wrap: "word", spans: [{ t: sanitizeText(value).replaceAll("\t", "    "), s: style }] });
  const rows = [];
  for (const m of messages) {
    const { type, subject, body, sender, ...details } = m;
    rows.push(line(heading(m), "customMessageLabel strong"), line([type, subject].filter(Boolean).join(" · "), "muted strong"));
    if (body) rows.push(line(body));
    rows.push(line(JSON.stringify(details, null, 2), "muted"));
  }
  if (!messages.length) rows.push(line(heading(), "customMessageLabel strong"));
  if (delivery.next) rows.push(line(delivery.next, "muted"));
  return jsx("col", { children: rows });
}
