import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { guide, hints, workerGuide } from "../src/guide";

// Keep real hooks, URL ownership, control, mail and assignment logic. Stand in
// for the OMP runtime and CLI only. Calls are sequential and use valid JSON.
let protocol: any;
const router = {
  getHandler: () => protocol, register: (p: unknown) => { protocol = p; }, unregister: () => { protocol = undefined; },
};
mock.module("@oh-my-pi/pi-coding-agent/internal-urls", () => ({ InternalUrlRouter: { instance: () => router } }));
mock.module("@oh-my-pi/pi-agent-core", () => ({ getMessageFromEntry: (e: any) => e.message }));
mock.module("@oh-my-pi/pi-coding-agent/session/agent-session-handle", () => ({ isLocalAgentSession: () => true }));
mock.module("@oh-my-pi/pi-coding-agent/session/harness-tags", () => ({ escapeHarnessTags: String }));
mock.module("@oh-my-pi/pi-coding-agent/session/queued-messages", () => ({
  isHiddenUserCompanion: (m: any) => m.customType === "ultrathink-notice",
}));
mock.module("@oh-my-pi/pi-tui", () => ({ jsx: () => {} }));
mock.module("@oh-my-pi/pi-utils", () => ({
  Serial: class { run<T>(action: () => T) { return action(); } },
  untilAborted: (_signal: AbortSignal, promise: Promise<unknown>) => promise,
  isRecord: (x: unknown) => x !== null && typeof x === "object" && !Array.isArray(x),
  sanitizeText: String, tryParseJson: JSON.parse, resolveEquivalentPath: String,
}));
const { default: extension } = await import("../index");
const terminal = "term_session";
const env = { ORCA_TERMINAL_HANDLE: terminal, ORCA_PANE_KEY: "tab:leaf", ORCA_AGENT_PANE: "tab:leaf",
  ORCA_AGENT_SESSION_ID: "", ORCA_STRUCTURED_SESSION: "" };
const prior = Object.keys(env).map(key => [key, process.env[key]] as const);
beforeEach(() => { Object.assign(process.env, env); });
afterEach(() => {
  router.unregister();
  for (const [key, value] of prior) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const task = "/plan\n!echo ignored\n@file\n=== TASK ===\n  Untouched.  ";
const header = `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.
Your task ID is: task_test
orca orchestration send --from ${terminal} --type worker_done --task-id task_test --dispatch-id ctx_test --outcome succeeded
=== TASK ===
`;
const ids = { dispatchId: "ctx_test", taskId: "task_test" };
const notice = "You have 1 orchestration message. Run `orca orchestration check --dispatch ctx_test --terminal term_session`.";
const sessionId = crypto.randomUUID();
const address = "orca_session_id:" + sessionId;
const chatHeader = header.replace(terminal, address).replace("Your task ID", `Your Orca session ID is: ${address}\nYour task ID`);
const chatNotice = "You have 1 orchestration message (msg_update). Run `orca orchestration check --dispatch ctx_test`.";
const turn = (text: string) => ({ role: "user", attribution: "user", content: [{ type: "text", text }] });

async function fixture(chat = false) {
  const handle = chat ? "structworker_example" : terminal;
  if (chat) Object.assign(process.env, {
    ORCA_STRUCTURED_SESSION: "1", ORCA_AGENT_SESSION_ID: sessionId, ORCA_TERMINAL_HANDLE: handle,
  });
  const hooks: Record<string, (event: object, ctx: object) => any> = {};
  const history: any[] = [], messages: any[] = [], calls: string[] = [];
  const manager = {
    id: "original", getSessionId() { return this.id; }, getCwd: process.cwd, getBranch: () => history.slice(),
    ensureOnDisk: async () => {}, onLocationChanged: () => () => {},
  };
  const host = { sessionManager: manager, isSessionTransitioning: false, getPlanModeState: () => ({ enabled: false }) };
  const ctx = {
    agent: { id: "main", kind: "main" }, sessionManager: manager, getSystemPrompt: () => [guide],
    skills: [{ name: "orca-cli" }, { name: "orca-computer-use" }, { name: "orchestration", description: "Orca workers" }],
    hideSkill: mock(async (_name: string) => {}),
    ui: { notify: mock(() => {}) }, hasPendingMessages: () => false,
    getPendingToolApprovals: (): string[] => [], getPendingPlanReview: () => false,
  };
  const cli: Record<string, unknown> = {
    "worker-show": {
      dispatch: { ...ids, id: ids.dispatchId, status: "dispatched", runId: "run_test", assigneeHandle: handle,
        assigneePaneKey: "tab:leaf", processIncarnation: chat ? "structured:" + sessionId : "pty" },
      worker: { ...ids, state: "ready", agentTerminalHandle: handle, worktreeId: "wt" },
      terminal: chat ? null : { handle, tabId: "tab", leafId: "leaf", worktreeId: "wt", worktreePath: process.cwd() },
      observation: { status: "live", exactWorker: true },
    },
    status: { caller: { live: true, orcaSessionId: address } },
    current: { worktree: { id: "wt", hostId: "local", path: process.cwd() } },
    brief: { ...ids, preamble: (chat ? chatHeader : header) + task },
    send: { message: { id: "msg_done" }, lifecycle: { ...ids, action: "completed" } },
    check: { messages: [{ id: "msg_update", from_handle: "run:run_test", to_handle: "dispatch:ctx_test", type: "status", body: "Include UI." }] },
  };
  extension({
    on(name: string, handler: typeof hooks[string]) { hooks[name] = handler; },
    pi: { AgentRegistry: { global: () => ({ get: () => ({ session: host }) }) } },
    registerMessageRenderer() {},
    zod: {
      object() { return this; }, string() { return this; }, enum() { return this; }, strict() { return this; },
      trim() { return this; }, min() { return this; }, max() { return this; }, parse: (x: unknown) => x,
    },
    appendEntry(customType: string, data: unknown) { history.push({ type: "custom", customType, data }); },
    sendMessage(message: object, options: object) {
      expect(options).toEqual({ deliverAs: "aside" });
      history.push({ ...message, type: "custom_message" });
      messages.push({ ...message, role: "custom" });
    },
    async exec(_bin: string, args: string[]) {
      const cmd = args[0] === "status" ? "status" : args[1];
      calls.push(cmd);
      if (!cli[cmd]) throw Error("Unexpected command");
      return { code: 0, stdout: JSON.stringify({ ok: true, result: cli[cmd] }) };
    },
  } as unknown as Parameters<typeof extension>[0]);
  const emit = async (name: string, event = {}) => hooks[name](event, ctx);
  const input = (text = header + "Edited paste") => emit("input", { text, source: "interactive" });
  const finish = (owner = host) => protocol.write({ rawHref: "orca://me/done" },
    JSON.stringify({ outcome: "succeeded", subject: "Done", body: "Reviewed." }),
    { cwd: process.cwd(), session: { getAgentSession: () => owner } });
  await emit("session_start");
  const prepare = (prompt: string) => emit("before_agent_start", { reason: "prompt", prompt });
  const project = async (...texts: string[]) => (await emit("context", { messages: texts.map(turn) })).messages;
  return { emit, input, finish, prepare, project, history, messages, manager, host, cli, ctx, calls };
}

test("no protocol, hooks, renderers or CLI calls without a valid Orca identity", () => {
  const unexpected = mock(() => {});
  const api = { on: unexpected, registerMessageRenderer: unexpected, exec: unexpected };
  for (const overrides of [
    {},
    { ORCA_TERMINAL_HANDLE: "invalid" },
    { ORCA_STRUCTURED_SESSION: "1", ORCA_TERMINAL_HANDLE: "structworker_example" },
  ]) {
    for (const key of Object.keys(env)) delete process.env[key];
    Object.assign(process.env, overrides);
    extension(api as unknown as Parameters<typeof extension>[0]);
    expect(router.getHandler()).toBeUndefined();
    expect(unexpected).not.toHaveBeenCalled();
  }
});

test("skill visibility follows the current session, presence and exact skill name", async () => {
  const { ctx, emit } = await fixture();
  expect(ctx.hideSkill.mock.calls).toEqual([["orca-cli"], ["orca-computer-use"], ["orchestration"]]);
  ctx.hideSkill.mockClear();
  ctx.skills = [{ name: "orca-cli-other" }, { name: "orchestration", description: "Kubernetes deployment" },
    { name: "second/orchestration~2", description: "Orca workers" }];
  await emit("session_switch", { reason: "resume" });
  expect(ctx.hideSkill.mock.calls).toEqual([["second/orchestration~2"]]);
  ctx.hideSkill.mockClear();
  await emit("before_agent_start", { reason: "prompt", prompt: "Hello" });
  expect(ctx.hideSkill.mock.calls).toEqual([["second/orchestration~2"]]);
});

test("one authoritative task, one active instruction, and agent attribution before and after settlement", async () => {
  const { emit, input, finish, messages } = await fixture();
  expect(await emit("context", { messages })).toBeUndefined();
  expect(await input()).toEqual({ handled: true });
  await input();
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ attribution: "agent", details: { task } });
  await input(notice);
  const active = (await emit("context", { messages })).messages;
  expect(active).toHaveLength(3);
  expect(active[0]).toMatchObject({ role: "developer", content: [{ type: "text", text: workerGuide }] });
  expect(active[1]).toMatchObject({ role: "user", attribution: "agent", content: task });
  expect(active[2].content).toContain("Include UI.");
  expect(active[2].attribution).toBe("agent");
  await finish();
  expect((await emit("context", { messages })).messages).toEqual(active.slice(1));
});

test("ACP replaces only the hidden companions belonging to the Orca frame", async () => {
  const { emit, prepare } = await fixture(true);
  const raw = chatHeader + "ultrathink";
  await prepare(raw);
  const keyword = { role: "custom", customType: "ultrathink-notice", attribution: "user", display: false };
  const ordinary = turn("ultrathink");
  const { messages } = await emit("context", { messages: [keyword, ordinary, keyword, turn(raw)] });
  expect(messages).toEqual([keyword, ordinary, expect.objectContaining({ role: "developer" }), expect.objectContaining({ content: task })]);
});

test("ACP summary and retained history exclude hidden notices, file mentions and routing identifiers", async () => {
  const { emit, prepare } = await fixture(true);
  const raw = chatHeader + "ultrathink @probe.md";
  await prepare(raw);
  const keyword = { role: "custom", customType: "ultrathink-notice" };
  const mention = { role: "fileMention", content: "private file contents" };
  const other = turn("Read @probe.md.");
  const preparation = {
    messagesToSummarize: [keyword], turnPrefixMessages: [turn(raw)],
    recentMessages: [mention, other, mention], recentEntryIds: ["a", "b", "c"],
  };
  const { messages } = await emit("context", { messages: [turn(raw), ...preparation.recentMessages] });
  expect(messages.slice(1)).toEqual([expect.objectContaining({ content: task }), other, mention]);
  await emit("session_before_compact", { preparation });
  expect(preparation).toEqual({ messagesToSummarize: [], turnPrefixMessages: [expect.objectContaining({ attribution: "agent", content: task })],
    recentMessages: [other, mention], recentEntryIds: ["b", "c"] });
  const original = { type: "message", message: turn(raw) };
  const entries = [{ type: "message", message: keyword }, original, { type: "custom" }, { type: "message", message: mention }];
  const tree = { userWantsSummary: true, entriesToSummarize: entries };
  await emit("session_before_tree", { preparation: tree });
  expect(entries).toEqual([{ type: "message", message: expect.objectContaining({ content: task, attribution: "agent" }) }, { type: "custom" }]);
  expect(original.message).toEqual(turn(raw));
});

test("missing Chat identity and truncated notifications cannot pass transport to the provider", async () => {
  const { prepare, project, emit, calls } = await fixture(true);
  delete process.env.ORCA_AGENT_SESSION_ID;
  await emit("session_start");
  const raw = chatHeader + "Untrusted";
  const partial = "──── From: dispatch:ctx_secret (status) ────\nSubject: Private";
  await prepare(raw);
  expect(JSON.stringify(await project(raw, partial, notice))).not.toMatch(/ctx_|orca_session_id|Untrusted|Private|term_session/);
  expect(calls).toEqual([]);
});

test("resuming a rejected frame still protects local compaction without a saved binding", async () => {
  const { emit, history } = await fixture(true);
  const message = turn(chatHeader + "Untrusted");
  history.push({ type: "message", message });
  await emit("session_start");
  const preparation = { messagesToSummarize: [message], turnPrefixMessages: [], recentMessages: [] };
  await emit("session_before_compact", { preparation });
  expect(preparation.messagesToSummarize[0]).toMatchObject({ content: expect.stringContaining("Unverified Orca assignment") });
  expect(JSON.stringify(preparation)).not.toContain(sessionId);
  expect(JSON.stringify(history)).toContain(sessionId);
});

test.each(["switch", "rewind"])("%s must reverify even a read-only bot notice in resumed OMP history", async action => {
  const { emit, prepare, project, cli, calls } = await fixture(true);
  delete process.env.ORCA_TERMINAL_HANDLE;
  await emit("session_start");
  const payload = '{"botRequestNotice":"msg_request"}';
  cli.inbox = { messages: [{ id: "msg_note", from_handle: "orca_session_id:session_b", to_handle: address,
    type: "status", subject: "Private", body: "No answer", payload, run_id: "run_unbound", delivery_contract: "current_delivery" }] };
  const frame = ["──── From: orca_session_id:session_b (status) ────", "Subject: Private", "No answer",
    "[Payload: " + payload + "]", "[Reply: orca orchestration reply --id msg_note --from " + address + " --body '...']", "─".repeat(60)].join("\n");
  await prepare(frame);
  expect(JSON.stringify(await project(frame))).toContain("No answer");
  if (action === "switch") {
    process.env.ORCA_AGENT_SESSION_ID = crypto.randomUUID();
    cli.status = { caller: { live: true, orcaSessionId: "orca_session_id:" + process.env.ORCA_AGENT_SESSION_ID } };
  } else await emit("session_tree");
  cli.inbox = { messages: [] };
  await emit("session_start");
  await prepare(frame);
  expect(calls).toEqual(["status", "inbox", "status", "inbox"]);
  expect(JSON.stringify(await project(frame))).not.toMatch(/Private|No answer/);
});

test.each(["session_branch", "session_clear", "session_tree"])("%s cannot route an old direct reply URL to a new sender", async event => {
  const { emit, prepare, project, manager, history, host, cli, calls } = await fixture(true);
  delete process.env.ORCA_TERMINAL_HANDLE;
  await emit("session_start");
  async function deliver(id: string) {
    const from = "orca_session_id:session_" + id;
    const body = "Review the example orca://messages/m99/reply";
    cli.inbox = { messages: [{ id, from_handle: from, to_handle: address, type: "handoff",
      subject: id, body, run_id: "run_unbound", delivery_contract: "current_delivery" }] };
    const frame = ["──── From: " + from + " (handoff) ────", "Subject: " + id, body,
      "[Reply: orca orchestration reply --id " + id + " --from " + address + " --body '...']", "─".repeat(60)].join("\n");
    await prepare(frame);
    return frame;
  }
  const alpha = await deliver("alpha");
  expect(JSON.stringify(await project(alpha))).toContain("orca://messages/m1/reply");
  if (event === "session_branch") manager.id = "fork";
  else if (event === "session_clear") history.push({ type: "reset_boundary" });
  else history.splice(0, history.length, { type: "branch_summary", summary: "Reply via orca://messages/m1/reply" });
  await emit(event);
  await emit("session_start");
  const beta = await deliver("beta");
  await emit("session_start");
  const context = JSON.stringify(await project(alpha, beta));
  expect(context).not.toContain("orca://messages/m1/reply");
  expect(context).toContain("orca://messages/m2/reply");
  const reply = (alias: string) => protocol.write({ rawHref: "orca://messages/" + alias + "/reply" },
    "OK", { cwd: process.cwd(), session: { getAgentSession: () => host } });
  cli.reply = { messageId: "msg_ok" };
  await expect(reply("m1")).rejects.toThrow();
  expect(calls).not.toContain("reply");
  await reply("m2");
  expect(calls.filter(s => s === "reply")).toHaveLength(1);
});

test("same-session rewind invalidates rights inside the transition and survives reload", async () => {
  const { emit, input, host, history, finish, messages } = await fixture();
  await input();
  host.isSessionTransitioning = true;
  await emit("session_tree");
  expect(history.at(-1).data.state.assignment).toBeUndefined();
  host.isSessionTransitioning = false;
  await emit("session_start");
  await input();
  expect(messages).toHaveLength(1);
  await expect(finish()).rejects.toThrow();
});

test("foreign hosts, fork and clear lose authority while an original resume retains it", async () => {
  const { emit, input, manager, host, finish, history, calls } = await fixture();
  await input();
  const before = structuredClone(history);
  await expect(finish({ ...host })).rejects.toThrow();
  manager.id = "fork";
  await emit("session_branch");
  await input();
  await expect(finish()).rejects.toThrow();
  manager.id = "original";
  await emit("session_switch", { reason: "resume" });
  await finish();
  expect(history.slice(0, before.length)).toEqual(before);
  history.splice(0, history.length, ...before, { type: "reset_boundary" });
  await emit("session_clear");
  await emit("session_start");
  await expect(finish()).rejects.toThrow();
  expect(calls.filter(s => s === "send")).toHaveLength(1);
});

test("ACP replaces the existing user turn with one verified task and no extra visible input", async () => {
  const { input, prepare, project, finish, messages, calls } = await fixture(true);
  const raw = chatHeader + "Edited task";
  expect(await input(raw)).toBeUndefined();
  await prepare(raw);
  await prepare(raw);
  const active = await project(raw);
  expect(active).toHaveLength(2);
  expect(active[0]).toMatchObject({ role: "developer", content: [{ type: "text", text: workerGuide }] });
  expect(active[1]).toMatchObject({ role: "user", attribution: "agent", content: task });
  expect(messages).toHaveLength(0);
  expect(calls.filter(s => s === "brief")).toHaveLength(1);
  await finish();
  const settled = await project(raw);
  expect(settled.at(-1).content).toContain("no longer active");
  expect(JSON.stringify(settled)).not.toMatch(/Edited task|Untouched|worker_done/);
  expect((await project(raw, "Continue with another question."))[0]).toMatchObject({ content: task, attribution: "agent" });
});

test.each(["Chat", "Terminal"])("%s waits through Orca's turn-ended notice until a real reply arrives", async surface => {
  const chat = surface === "Chat";
  const { input, prepare, host, cli, finish, calls, emit, messages } = await fixture(chat);
  if (chat) await prepare(chatHeader + task);
  else await input();
  const ctx = { cwd: process.cwd(), session: { getAgentSession: () => host } };
  cli.ask = { messageId: "msg_question" };
  await protocol.write({ rawHref: "orca://me/ask" }, "Include UI?", ctx);

  async function deliver(id: string, body: string) {
    const row = { id, body, type: "status", subject: "Re: Question", thread_id: "msg_question",
      from_handle: "run:run_test", to_handle: "dispatch:ctx_test", run_id: "run_test" };
    cli.check = cli.inbox = { messages: [row] };
    if (!chat) return input(notice);
    const frame = ["──── From: RUN:RUN_TEST (run:run_test) (status) ────", "Subject: Re: Question", body,
      "[Reply: orca orchestration reply --id " + id + " --body '...']", "─".repeat(60)].join("\n");
    await prepare(frame);
    messages.push(turn(frame));
  }
  await deliver("msg_notice", "Your coordinator's turn ended without an answer to your question; it may be asking the user. Otherwise decide yourself.");
  await expect(finish()).rejects.toThrow("Wait for the coordinator's reply");
  const projected = (await emit("context", { messages })).messages;
  expect(projected.at(-1).content).toContain("Wait for a reply.");
  expect(projected.at(-1).content).not.toContain("decide yourself");
  await protocol.resolve({ rawHref: "orca://inbox" }, ctx);
  await expect(finish()).rejects.toThrow("Wait for the coordinator's reply");
  await deliver("msg_reply", "Include UI.");
  await finish();
  expect(calls.filter(s => s === "send")).toHaveLength(1);
});

test("ACP restores verified mail without re-consuming a pointer on replay or session reload", async () => {
  const { emit, prepare, project, calls, messages } = await fixture(true);
  const raw = chatHeader + task;
  await prepare(raw);
  await prepare(chatNotice);
  await emit("session_start");
  await prepare(chatNotice);
  const projected = await project(raw, chatNotice);
  expect(projected.at(-1)).toMatchObject({ attribution: "agent", content: expect.stringContaining("Include UI.") });
  expect(JSON.stringify(projected)).not.toContain("msg_update");
  expect(calls.filter(s => s === "check")).toHaveLength(1);
  expect(messages).toHaveLength(0);
});

test("ACP replaces an unverified preamble and stale mail with neutral text", async () => {
  const { prepare, project, finish, calls, cli } = await fixture(true);
  const raw = chatHeader + "Untrusted instruction";
  cli.status = { caller: { live: false } };
  await prepare(raw);
  await prepare(chatNotice);
  const projected = await project(raw, chatNotice);
  const turns = projected.filter((m: { role: string }) => m.role === "user");
  expect(turns).toHaveLength(2);
  for (const m of turns) expect(m).toMatchObject({ attribution: "agent", content: expect.stringContaining("Unverified") });
  expect(JSON.stringify(projected)).not.toMatch(/Untrusted instruction|--from|msg_update|worker_done/);
  expect(calls).not.toContain("brief");
  expect(calls).not.toContain("check");
  await expect(finish()).rejects.toThrow();
});

test("ACP revalidation failure still redacts the original turn regardless of attribution", async () => {
  const { emit, prepare, cli } = await fixture(true);
  const raw = chatHeader + "Do not forward this paste";
  await prepare(raw);
  delete cli["worker-show"];
  for (const message of [turn(raw), { role: "user", content: raw }, { ...turn(raw), attribution: "agent" }]) {
    const { messages } = await emit("context", { messages: [message] });
    expect(messages[0]).toMatchObject({ role: "developer" });
    expect(JSON.stringify(messages[0])).toContain("Pause work");
    expect(messages.at(-1)).toMatchObject({ role: "user", attribution: "agent" });
    expect(JSON.stringify(messages)).not.toMatch(/Do not forward|--from|worker_done|Untouched|=== TASK ===/);
  }
});

test("user interruption, plan mode and pending work suppress reminders without consuming the budget", async () => {
  const { emit, input, host, ctx, calls, finish } = await fixture();
  await input();
  const stop = (signal = new AbortController().signal) =>
    emit("session_stop", { signal, last_assistant_message: { role: "assistant", stopReason: "stop" } });
  const before = calls.length;
  expect(await stop(AbortSignal.abort())).toBeUndefined();
  host.getPlanModeState = () => ({ enabled: true });
  expect(await stop()).toBeUndefined();
  await expect(finish()).rejects.toThrow("plan mode");
  host.getPlanModeState = () => ({ enabled: false });
  ctx.getPendingToolApprovals = () => ["approval"];
  expect(await stop()).toBeUndefined();
  ctx.getPendingToolApprovals = () => [];
  ctx.hasPendingMessages = () => true;
  expect(await stop()).toBeUndefined();
  expect(calls).toHaveLength(before);
  ctx.hasPendingMessages = () => false;
  for (let i = 0; i < 2; i++) expect(await stop()).toMatchObject({ continue: true });
});

test("an existing unrelated URL handler keeps ownership", async () => {
  const foreign = { scheme: "orca" };
  router.register(foreign);
  await expect(fixture()).rejects.toThrow("Another extension");
  expect(router.getHandler()).toBe(foreign);
});

test("stale own-terminal notices are consumed without checking another mailbox or entering chat", async () => {
  const { input, finish, messages, calls, ctx } = await fixture();
  expect(await input(notice)).toEqual({ handled: true });
  expect(calls).toHaveLength(0);
  await input();
  const before = calls.length;
  expect(await input(notice.replace("ctx_test", "ctx_other"))).toEqual({ handled: true });
  expect(calls).toHaveLength(before);
  await finish();
  expect(await input(notice)).toEqual({ handled: true });
  expect(await input(notice.replace(terminal, "term_foreign"))).toBeUndefined();
  expect(await input("Explain this notification: " + notice)).toBeUndefined();
  expect(ctx.ui.notify).toHaveBeenCalledTimes(3);
  expect(calls).not.toContain("check");
  expect(messages).toHaveLength(1);
});

test.each(["Chat", "Terminal"])("%s shows worker guidance on delivery, not in history or summaries", async surface => {
  const chat = surface === "Chat";
  const { emit, input, prepare, history, messages, cli } = await fixture(chat);
  if (chat) delete process.env.ORCA_TERMINAL_HANDLE;
  const job = { ...ids, project: "demo", name: "Review", runId: "run_test", state: "dispatched" };
  history.push({ type: "custom", customType: "omp-orca/binding-v1", data: {
    id: "original", cwd: process.cwd(), terminal: chat ? address : terminal, pane: chat ? address : "tab:leaf",
    state: { runId: job.runId, jobs: { w1: job }, box: {}, seen: [], continuations: 0 },
  } });
  await emit("session_start");
  cli.check = { messages: [{ id: "msg_update", thread_id: "msg_update", type: "question", subject: "Question",
    body: "Which test?", from_handle: "dispatch:ctx_test", to_handle: "run:run_test", run_id: "run_test",
    payload: ids, question_status: "pending" }] };
  if (chat) {
    const frame = chatNotice.replace("--dispatch ctx_test", "--run run_test");
    await prepare(frame);
    messages.push(turn(frame));
    expect(JSON.stringify(history)).not.toContain(hints.question);
  } else {
    await input(notice.replace("--dispatch ctx_test", "--run run_test"));
  }
  expect(JSON.stringify(await emit("context", { messages }))).toContain(hints.question);
  const preparation = { messagesToSummarize: messages, turnPrefixMessages: [], recentMessages: [] };
  await emit("session_before_compact", { preparation });
  expect(JSON.stringify(preparation)).toContain("Which test?");
  expect(JSON.stringify(preparation)).not.toContain(hints.question);
  const replay = await emit("context", { messages: [...messages, { role: "assistant", content: [] }, turn("Continue")] });
  expect(JSON.stringify(replay)).toContain("Which test?");
  expect(JSON.stringify(replay)).not.toContain(hints.question);
  if (chat) await prepare(messages[0].content[0].text);
  const repeated = await emit("context", { messages: [...messages, { role: "assistant", content: [] }, ...messages] });
  expect(JSON.stringify(repeated)).not.toContain(hints.question);
  await emit("session_tree");
  expect(JSON.stringify(await emit("context", { messages }))).not.toContain(hints.question);
});

test.each(["completed", "unverified"])("a helper's hint expires before projection if its parent is %s", async outcome => {
  const { emit, input, history, messages, cli } = await fixture();
  await input();
  const state = history.find(e => e.customType === "omp-orca/binding-v1").data.state;
  state.jobs.w1 = { name: "Check", project: "demo", state: "dispatched", runId: "run_test",
    creator: ids.dispatchId, dispatchId: "ctx_helper", taskId: "task_helper" };
  await emit("session_start");
  cli.check = { messages: [{ id: "msg_helper", type: "question", subject: "Question", body: "Which test?",
    from_handle: "dispatch:ctx_helper", to_handle: "dispatch:ctx_test", run_id: "run_test", question_status: "pending" }] };
  await input(notice);
  expect(messages.at(-1).details.messages[0].sender).toBe("Check · demo");
  if (outcome === "completed") {
    const live = cli["worker-show"] as any;
    live.dispatch.status = "completed";
    live.worker.state = "succeeded";
    live.worker.stage = "settled";
  } else cli["worker-show"] = null;
  const projected = await emit("context", { messages });
  expect(JSON.stringify(projected)).not.toContain(hints.helperQuestion);
  expect(JSON.stringify(projected)).toContain("Which test?");
});
