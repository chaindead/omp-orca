import { expect, mock, test } from "bun:test";
import { hints } from "../src/guide";
import type { State } from "../src/control";

// Sequential calls with already valid input. The installed-OMP tests exercise
// the real loader, Serial and schema validation. No subprocesses run here.
mock.module("@oh-my-pi/pi-utils", () => ({
  Serial: class { run<T>(action: () => T) { return action(); } },
  isRecord: (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v),
  sanitizeText: String, tryParseJson: JSON.parse,
}));
mock.module("@oh-my-pi/pi-tui", () => ({ jsx: () => {} }));
const { Control, empty } = await import("../src/control");
const { cli, OrcaError } = await import("../src/cli");
const schema = {
  object() { return this; }, string() { return this; }, enum() { return this; },
  trim() { return this; }, min() { return this; }, max() { return this; }, strict() { return this; },
  parse: (value: unknown) => value,
};
const api = { zod: schema } as unknown as ConstructorParameters<typeof Control>[0];
const ids = { runId: "run_team", taskId: "task_main", dispatchId: "ctx_main" };
const terminal = "term_control";
const report = { outcome: "succeeded", subject: "Done", body: "Reviewed the files." } as const;
const receipt = { message: { id: "msg_done" }, lifecycle: { ...ids, action: "completed" } };
const done = "orca://me/done";
const notice = "You have 1 orchestration message. Run `orca orchestration check --dispatch ctx_main --terminal term_control`.";

function fixture() {
  const state = empty();
  state.assignment = { ...ids, terminal, paneKey: "tab:leaf", worktreeId: "wt", incarnation: "process" };
  const live = {
    dispatch: { ...ids, id: ids.dispatchId, status: "dispatched", assigneeHandle: terminal,
      assigneePaneKey: "tab:leaf", processIncarnation: "process" },
    worker: { dispatchId: ids.dispatchId, state: "ready", stage: "injected", agentTerminalHandle: terminal, worktreeId: "wt" },
    observation: { status: "live", exactWorker: true },
    terminal: { handle: terminal, tabId: "tab", leafId: "leaf", worktreeId: "wt", worktreePath: process.cwd() },
  };
  const routes: Record<string, unknown> = {
    "worker-show": live, send: receipt, ask: { messageId: "msg_question" },
  };
  const calls: string[][] = [];
  const saved: State[] = [];
  const control = new Control(api, terminal, process.cwd(), state, async () => { saved.push(structuredClone(state)); });
  const call = async (args: string[]) => {
    expect(args[0]).toBe("orchestration");
    calls.push(args);
    const result = routes[args[1]];
    if (!result) throw new Error("Unexpected operation " + args[1]);
    if (args.includes("worker_done")) expect(saved.at(-1)?.pending?.report).toEqual(report);
    if (result instanceof Error) throw result;
    return result;
  };
  const finish = () => control.write(call, done, JSON.stringify(report));
  const sends = () => calls.filter(args => args[1] === "send");
  return { state, live, routes, calls, saved, control, call, finish, sends };
}

test("persist the exact report before sending, verify the live receipt and never submit twice", async () => {
  const { state, saved, finish, sends } = fixture();
  expect(await finish()).toMatchObject({ confirmed: true });
  expect(await finish()).toMatchObject({ alreadySubmitted: true });
  expect(sends()).toHaveLength(1);
  expect(sends()[0]).toEqual(expect.arrayContaining(["--from", terminal, "--task-id", ids.taskId, "--dispatch-id", ids.dispatchId]));
  expect(saved.at(-1)?.done).toBe(ids.dispatchId);
  expect(state.assignment).toBeUndefined();
  expect(state.pending).toBeUndefined();
});

test("a missing or mismatched lifecycle never confirms a report", async () => {
  for (const lifecycle of [undefined, { ...receipt.lifecycle, taskId: "task_other" },
    { ...receipt.lifecycle, dispatchId: "ctx_other" }, { ...receipt.lifecycle, action: "failed" }]) {
    const { state, routes, finish, sends } = fixture();
    routes.send = { ...receipt, lifecycle };
    await expect(finish()).rejects.toThrow();
    await expect(finish()).rejects.toThrow();
    expect(state.done).toBeUndefined();
    expect(sends()).toHaveLength(1);
  }
});

test("after a lost receipt, only the matching completed request and lifecycle confirm worker_done", async () => {
  for (const valid of [true, false]) {
    const { live, routes, finish, sends, control, state, call } = fixture();
    routes.send = new OrcaError("Lost receipt", "request_done");
    await expect(finish()).rejects.toThrow("Lost receipt");
    expect(await control.stop(call)).toBeUndefined();
    live.dispatch.status = "completed";
    live.worker.state = "succeeded";
    live.worker.stage = "settled";
    routes["request-show"] = {
      requestId: "request_done", method: "orchestration.send", state: "completed",
      receipt: valid ? receipt : { messageId: "msg_other", lifecycle: { ...receipt.lifecycle, dispatchId: "ctx_other" } },
    };
    await control.active(call);
    expect(state.done).toBe(valid ? ids.dispatchId : undefined);
    expect(sends()).toHaveLength(1);
  }
});

test("Orca-authorized retries require the original report and exact request", async () => {
  const { routes, finish, sends, control, call } = fixture();
  routes.send = new OrcaError("Retry permitted", "request_done", true);
  await expect(finish()).rejects.toThrow("Retry permitted");
  routes.send = receipt;
  await expect(control.write(call, done, JSON.stringify({ ...report, body: "Changed" }))).rejects.toThrow();
  routes["request-show"] = { requestId: "request_other", state: "pending", method: "orchestration.send" };
  await expect(finish()).rejects.toThrow();
  expect(sends()).toHaveLength(1);
  routes["request-show"] = { requestId: "request_done", state: "pending", method: "orchestration.send" };
  expect(await finish()).toMatchObject({ confirmed: true });
  expect(sends()[1]).toEqual([...sends()[0], "--retry-request", "request_done"]);
});

test("losing a retry receipt preserves its identity without authorizing another retry", async () => {
  const { routes, finish, sends, state } = fixture();
  routes.send = new OrcaError("Retry permitted", "request_done", true);
  await expect(finish()).rejects.toThrow("Retry permitted");
  routes["request-show"] = { requestId: "request_done", state: "pending", method: "orchestration.ask" };
  await expect(finish()).rejects.toThrow("reconcile");
  routes["request-show"] = { requestId: "request_done", state: "pending", method: "orchestration.send" };
  routes.send = new OrcaError("Lost again");
  await expect(finish()).rejects.toThrow("Lost again");
  expect(state.pending?.requestId).toBe("request_done");
  await expect(finish()).rejects.toThrow("unconfirmed");
  expect(sends()).toHaveLength(2);
});

test("a missed terminal-sender report can be recovered only for its owned worker", async () => {
  const { state, control, routes, calls, call } = fixture();
  state.assignment = undefined;
  state.runId = ids.runId;
  state.jobs.w1 = { ...ids, name: "Review", project: "demo", terminal, state: "succeeded" };
  const message = {
    type: "worker_done", id: "msg_done", from_handle: terminal, to_handle: "run:" + ids.runId, run_id: ids.runId,
    subject: report.subject, body: report.body, payload: { ...ids, outcome: "succeeded" },
  };
  for (const patch of [{ from_handle: "term_other" }, { payload: { ...message.payload, taskId: "task_other" } }]) {
    routes.inbox = { messages: [{ ...message, ...patch }] };
    const inbox = await control.read(call, "orca://inbox");
    expect(JSON.stringify(inbox)).not.toContain("Review · demo");
    expect(state.jobs.w1.result).toBeUndefined();
  }
  routes.inbox = { messages: [message] };
  expect(await control.read(call, "orca://inbox")).toMatchObject({ messages: [{ from: "Review · demo" }] });
  expect(await control.read(call, "orca://workers/w1")).toMatchObject({ result: report });
  expect(calls.some(args => args[1] === "check")).toBeFalse();
});

const question = {
  id: "msg_ask", thread_id: "msg_ask", type: "question", subject: "Question", body: "Which test?",
  from_handle: "dispatch:ctx_main", to_handle: "run:run_team", run_id: ids.runId,
  payload: { dispatchId: ids.dispatchId, taskId: ids.taskId, question: "Which test?" },
};
const runNotice = notice.replace("--dispatch ctx_main", "--run run_team");
function coordinator() {
  const f = fixture();
  f.state.assignment = undefined;
  f.state.runId = ids.runId;
  f.state.jobs.w1 = { ...ids, name: "Review", project: "demo", state: "dispatched" };
  f.routes.check = { messages: [question] };
  f.routes.inbox = { messages: [{ ...question, question_status: "pending" }] };
  f.routes.send = { messageId: "msg_status" };
  return f;
}

test("hold a verified unanswered question only at turn end, never from history or twice", async () => {
  const { control, call, calls, sends, state } = coordinator();
  await control.read(call, "orca://inbox");
  await control.holdQuestions(call);
  await control.deliver(call, runNotice);
  expect(sends()).toHaveLength(0);
  expect(calls.some(args => args.includes("--pending-questions"))).toBeFalse();
  expect(await control.holdQuestions(call)).toBeUndefined();
  expect(sends()).toEqual([["orchestration", "send", "--to", question.from_handle, "--type", "status",
    "--delivery", "immediate", "--thread-id", question.id, "--subject", "Asking the user", "--body", expect.any(String)]]);
  await control.read(call, "orca://inbox");
  const resumed = new Control(api, terminal, process.cwd(), structuredClone(state), async () => {});
  await resumed.deliver(call, runNotice);
  await resumed.holdQuestions(call);
  expect(calls.filter(args => args.includes("--pending-questions"))).toHaveLength(1);
  expect(sends()).toHaveLength(1);
});

test("ACP rechecks whether the inline question is still open at turn end, without consuming mail", async () => {
  const { state, call, calls } = coordinator();
  const control = new Control(api, "orca_session_id:session_a", process.cwd(), state, async () => {});
  const frame = ["──── From: dispatch:ctx_main (question) ────", "Subject: Question", question.body,
    "[Payload: " + JSON.stringify(question.payload) + "]", "[Reply: orca orchestration reply --id msg_ask --body '...']",
    "─".repeat(60)].join("\n");
  await control.deliver(call, frame);
  expect(calls.map(args => args[1])).toEqual(["inbox"]);
  expect(await control.holdQuestions(call)).toBeUndefined();
  expect(calls.map(args => args[1])).toEqual(["inbox", "inbox", "send"]);
  expect(calls[1]).toEqual(["orchestration", "inbox", "--terminal", "run:run_team", "--pending-questions", "--limit", "50", "--full"]);
});

test("a reply before turn end leaves nothing to hold, even if another question is still pending", async () => {
  const { control, call, routes, sends } = coordinator();
  await control.deliver(call, runNotice);
  routes.reply = { messageId: "msg_answer" };
  await control.write(call, "orca://messages/m1/reply", "Use the smoke test.");
  routes.inbox = { messages: [{ ...question, id: "msg_other", question_status: "pending" }] };
  await control.holdQuestions(call);
  expect(sends()).toHaveLength(0);
});

test("ignore foreign, finished, mismatched and already released questions", async () => {
  for (const patch of [{ state: "succeeded" }, { creator: "ctx_other" }, { result: report }]) {
    const { control, call, state, sends } = coordinator();
    await control.deliver(call, runNotice);
    Object.assign(state.jobs.w1, patch);
    await control.holdQuestions(call);
    expect(sends()).toHaveLength(0);
  }
  for (const patch of [{ from_handle: "dispatch:ctx_other" }, { thread_id: "msg_other" },
    { payload: { ...question.payload, taskId: "task_other" } }, { question_status: "closed" }, { follow_up: {} }]) {
    const { control, call, routes, sends } = coordinator();
    routes.check = { messages: [{ ...question, ...patch }] };
    await control.deliver(call, runNotice);
    await control.holdQuestions(call);
    expect(sends()).toHaveLength(0);
  }
  for (const patch of [{ question_told: "unanswered" }, { question_status: "answered" }, { run_id: "run_other" }]) {
    const { control, call, routes, sends } = coordinator();
    routes.inbox = { messages: [{ ...question, question_status: "pending", ...patch }] };
    await control.deliver(call, runNotice);
    await control.holdQuestions(call);
    expect(sends()).toHaveLength(0);
  }
});

test("a failed hold preserves the question, warns and never resends blindly", async () => {
  const interrupted = coordinator();
  interrupted.routes.inbox = { connectionLost: true, messages: [{ ...question, question_status: "pending" }] };
  await interrupted.control.deliver(interrupted.call, runNotice);
  expect(await interrupted.control.holdQuestions(interrupted.call)).toContain("could not confirm");
  expect(interrupted.sends()).toHaveLength(0);
  for (const op of ["inbox", "send"]) {
    const { control, call, routes, sends } = coordinator();
    routes[op] = new OrcaError("Lost receipt");
    const delivery = await control.deliver(call, runNotice);
    expect(await control.holdQuestions(call)).toContain("could not confirm");
    expect(delivery.messages[0].reply).toBe("orca://messages/m1/reply");
    await control.deliver(call, runNotice);
    await control.holdQuestions(call);
    expect(sends()).toHaveLength(op === "inbox" ? 0 : 1);
  }
});

test("questions suspend completion and reminders until a correlated reply", async () => {
  const { control, call, routes, state, finish } = fixture();
  await control.write(call, "orca://me/ask", "Choose a scope.");
  expect(await control.stop(call)).toBeUndefined();
  await expect(finish()).rejects.toThrow();
  const reply = { id: "msg_reply", from_handle: "run:run_team", to_handle: "dispatch:ctx_main", type: "status", subject: "Re: Question" };
  routes.check = { messages: [{ ...reply, thread_id: "msg_question",
    body: "Your coordinator stopped without answering your question and has no worker running for it. Decide it yourself." }] };
  await control.deliver(call, notice);
  expect(state.waiting).toBe("msg_question");
  await expect(finish()).rejects.toThrow();
  for (const thread_id of ["msg_other", "msg_question"]) {
    routes.check = { messages: [{ ...reply, thread_id }] };
    await control.deliver(call, notice);
    expect(state.waiting).toBe(thread_id === "msg_question" ? undefined : "msg_question");
  }
  expect(state.continuations).toBe(0);
});

test("recover a lost question receipt before correlating inbox history, without asking again", async () => {
  const { control, call, calls, state, routes } = fixture();
  routes.ask = new OrcaError("Lost question receipt", "request_ask");
  await expect(control.write(call, "orca://me/ask", "Choose a scope.")).rejects.toThrow();
  expect(state.waitingRequest).toBe("request_ask");
  routes["request-show"] = {
    requestId: "request_ask", state: "completed", method: "orchestration.ask", receipt: { messageId: "msg_ask" },
  };
  routes.inbox = { messages: [{ id: "msg_answer", type: "status", from_handle: "run:run_team",
    to_handle: "dispatch:ctx_main", thread_id: "msg_ask", subject: "Re: Question" }] };
  await control.read(call, "orca://inbox");
  expect(state.waiting).toBeUndefined();
  expect(state.waitingRequest).toBeUndefined();
  expect(calls.filter(args => args[1] === "ask")).toHaveLength(1);
  expect(calls.some(args => args[1] === "check")).toBeFalse();
});

test("a rejected escalation should not put the worker into a permanent wait", async () => {
  const { state, control, call, routes } = fixture();
  routes.send = { message: { id: "msg_rejection" }, lifecycle: { action: "rejected" } };
  await expect(control.write(call, "orca://me/blocked", "Need access.")).rejects.toThrow();
  expect(state.waiting).toBeUndefined();
});

test("unknown helper suppresses auto-continuation and completion, then two reminders and one escalation", async () => {
  const { state, control, call, routes, finish, sends } = fixture();
  state.jobs.w1 = { name: "Helper", project: "demo", creator: ids.dispatchId, state: "outcome_unknown" };
  expect(await control.stop(call)).toBeUndefined();
  await expect(finish()).rejects.toThrow();
  expect(state.continuations).toBe(0);
  state.jobs.w1.state = "failed";
  routes.send = { message: { id: "msg_blocked" } };
  for (let i = 0; i < 2; i++) expect(await control.stop(call)).toMatchObject({ continue: true });
  expect(await control.stop(call)).toBeUndefined();
  expect(await control.stop(call)).toBeUndefined();
  expect(state.waiting).toBe("msg_blocked");
  expect(sends()).toHaveLength(1);
  expect(sends()[0]).toContain("escalation");
});

test("resuming with a new sibling checkout cannot reassign an old project link", async () => {
  const { control, saved } = fixture();
  control.state.assignment = undefined;
  const setup = { repoId: "repo", setupState: "ready", hostId: "local", displayName: "demo" };
  const checkout = (id: string) => ({
    ...setup, id, branch: "refs/heads/" + id, path: "/" + id, identity: { key: id, executionHostId: "local" },
  });
  const worktrees = [checkout("main")];
  const call = async (args: string[]) => args[1] === "list" ? { worktrees } : { setups: [setup] };
  expect(await control.read(call, "orca://projects")).toContain("orca://projects/demo/workers");
  const resumed = new Control(api, terminal, process.cwd(), saved.at(-1)!, async () => {});
  worktrees.unshift(checkout("child"));
  const listing = String(await resumed.read(call, "orca://projects"));
  expect(listing).toMatch(/child.*orca:\/\/projects\/demo-2\/workers/);
  expect(listing).toMatch(/main.*orca:\/\/projects\/demo\/workers/);
});

test("unsent operations are refused without erasing uncertainty about earlier attempts", async () => {
  for (const data of [{ requestSent: false }, { recovery: { disposition: "not_sent" } }, { effectsApplied: false }]) {
    const exec = async () => ({ code: 1, stdout: JSON.stringify({ ok: false, error: { data } }) });
    const call = cli({ exec } as unknown as typeof api, () => {}, new AbortController().signal);
    await expect(call(["orchestration", "ask"])).rejects.toMatchObject({ refused: true });
    await expect(call(["orchestration", "send", "--retry-request", "req"])).rejects.toMatchObject({ refused: false });
  }
});

test("mark only the exact current checkout and leave links unchanged when verification fails", async () => {
  const { control } = coordinator();
  const setup = { repoId: "repo", setupState: "ready", hostId: "local", displayName: "demo" };
  const checkout = (id: string, path: string) => ({
    ...setup, id, branch: "refs/heads/" + id, path, identity: { key: id, executionHostId: "local" },
    address: { environment: "local", worktree: "identity:" + id },
  });
  const main = checkout("main", process.cwd()), other = checkout("first", "/unrelated");
  const worktrees = [other, main];
  const list = async (worktree: unknown) => String(await control.read(async args => {
    if (args[1] === "setups") return { setups: [setup] };
    if (args[1] === "list") return { worktrees };
    if (worktree instanceof Error) throw worktree;
    return { worktree };
  }, "orca://projects")).split("\n\n")[0];
  const prior = process.env.ORCA_WORKTREE_ID;
  try {
    process.env.ORCA_WORKTREE_ID = other.id;
    expect(await list(main)).not.toContain("[current]");
    process.env.ORCA_WORKTREE_ID = main.id;
    const initial = await list(main);
    expect(initial.split("\n")[1]).toMatch(/^- \[current\].*main.*demo-2\/workers/);
    const unmarked = initial.replace("[current] ", "");
    for (const entry of [other, null, new Error("unavailable"), { ...main, repoId: "foreign" },
      { ...main, address: other.address }, { ...main, branch: "moved" }, { ...main, hostId: "remote" }]) {
      expect(await list(entry)).toBe(unmarked);
    }
    worktrees.push({ ...other, id: main.id, identity: { ...main.identity, key: "ambiguous" } });
    expect(await list(main)).not.toContain("[current]");
  } finally {
    if (prior === undefined) delete process.env.ORCA_WORKTREE_ID;
    else process.env.ORCA_WORKTREE_ID = prior;
  }
});

test("reply and question failures discourage resending and preserve reconciliation", async () => {
  const { control, call, routes, calls } = coordinator();
  await control.deliver(call, runNotice);
  routes.reply = {};
  await expect(control.write(call, "orca://messages/m1/reply", "Go")).rejects.toThrow(hints.sendFailure);
  expect(calls.filter(args => args[1] === "reply")).toHaveLength(1);
  const worker = fixture();
  worker.routes.ask = new OrcaError("Lost", "req_lost");
  await expect(worker.control.write(worker.call, "orca://me/ask", "Choose")).rejects.toThrow(hints.sendFailure);
  expect(worker.state.waitingRequest).toBe("req_lost");
});

test("different projects sharing a display name expose their checkout paths even on different branches", async () => {
  const { control } = coordinator();
  const setups = ["one", "two"].map(repoId => ({ repoId, setupState: "ready", hostId: "local", displayName: "portal" }));
  const worktrees = setups.map(({ repoId, hostId }, i) => ({
    repoId, hostId, id: repoId, branch: i ? "release" : "main", path: "/" + repoId + "/portal",
    identity: { key: repoId, executionHostId: "local" },
  }));
  const listing = await control.read(async () => ({ worktrees, setups }), "orca://projects");
  expect(listing).toMatch(/main.*\/one\/portal.*orca:\/\/projects\/portal\/workers/);
  expect(listing).toMatch(/release.*\/two\/portal.*orca:\/\/projects\/portal-2\/workers/);
});
