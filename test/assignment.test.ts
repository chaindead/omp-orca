import { expect, test } from "bun:test";
import { accept, dispatchIdOf, isAssignment, verify } from "../src/assignment";
import { identity } from "../src/identity";

const cwd = process.cwd();
const terminal = "term_example";
const task = "/plan \r\n!echo nothing\n@file\n=== TASK ===\n  Trailing spaces   \n";
const envelope = `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.
Your coordinator receives mail you send with no recipient.
Your task ID is: task_example

=== CLI COMMANDS ===
orca orchestration send --from ${terminal} --type worker_done --task-id task_example --dispatch-id ctx_example --outcome succeeded

=== TASK ===
`;
const pointer = "You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca-ide orchestration brief --dispatch ctx_example`, then follow it.";

function fixture() {
  const live = {
    dispatch: {
      id: "ctx_example", runId: "run_example", taskId: "task_example", status: "pending",
      assigneeHandle: terminal, assigneePaneKey: "tab:leaf", processIncarnation: "first",
      capabilityRevokedAt: null as string | null, creatorDispatchId: "ctx_parent", hostScope: { kind: "local" },
    },
    worker: { dispatchId: "ctx_example", agentTerminalHandle: terminal, state: "starting", stage: "prompt", worktreeId: "tree" },
    observation: { status: "live", exactWorker: true },
    terminal: { handle: terminal, tabId: "tab", leafId: "leaf", worktreeId: "tree", worktreePath: cwd },
  };
  const brief = { dispatchId: "ctx_example", taskId: "task_example", preamble: envelope + task };
  const calls: string[] = [];
  async function call(args: string[]) {
    const cmd = args[1];
    expect(args).toEqual(["orchestration", cmd, "--dispatch", "ctx_example", "--full"]);
    calls.push(cmd);
    if (cmd === "worker-show") return live;
    if (cmd === "brief") return brief;
    throw Error("Unexpected command.");
  }
  return { live, brief, calls, call };
}

test("the pending dispatch can start its turn using the exact Orca brief", async () => {
  const { call, calls, live } = fixture();
  const pasted = "Please carry out this task from my Orca coordinator by following the brief I pasted below.\n<pasted_content>\n" +
    envelope + "untrusted edits --dispatch-id ctx_another</pasted_content>";
  expect(isAssignment(pasted)).toBe(true);
  expect(dispatchIdOf(pasted)).toEqual("ctx_example");
  const result = await accept(call, pasted, terminal, cwd);
  expect(result.task).toBe(task);
  expect(calls).toEqual(["worker-show", "brief", "worker-show"]);
  expect(result.assignment).toMatchObject({
    terminal, paneKey: "tab:leaf", dispatchId: "ctx_example", creatorDispatchId: "ctx_parent",
  });
  expect(JSON.stringify(result.assignment)).not.toContain("Trailing spaces");
  live.worker.state = "ready";
  live.dispatch.status = "dispatched";
  expect(await verify(call, result.assignment, cwd)).toBe("active");
});

test("short pointer fetches only the verified assignment", async () => {
  const { call } = fixture();
  expect(isAssignment(pointer)).toBe(true);
  expect((await accept(call, pointer, terminal, cwd)).task).toBe(task);
  expect(isAssignment("Explain this:\n" + envelope)).toBe(false);
  expect(isAssignment("=== TASK ===\nhello")).toBe(false);
});

test("malformed selectors, pasted commands and foreign senders cannot reach the CLI", async () => {
  const { call, calls } = fixture();
  for (const text of [
    envelope.replace(terminal, "term_foreign"),
    envelope.replace("ctx_example", "ctx_example;exit"),
    envelope.replace("--outcome", "--dispatch-id ctx_foreign --outcome"),
    envelope.replace("--outcome", "--task-id task_foreign --outcome"),
    envelope.replace("--outcome", "--from term_foreign --outcome"),
    envelope.replace("=== TASK ===", ""),
    pointer.replace("orca-ide", "./other"),
    pointer + " && exit",
  ]) await expect(accept(call, text, terminal, cwd)).rejects.toThrow();
  expect(calls).toEqual([]);
});

test("reject a different assignee, pane, checkout, non-local host or unverified process before reading a brief", async () => {
  type Live = ReturnType<typeof fixture>["live"];
  const mutations: ((value: Live) => void)[] = [
    x => x.dispatch.runId = "",
    x => x.worker.dispatchId = "ctx_foreign",
    x => x.dispatch.assigneeHandle = "term_other",
    x => x.terminal.leafId = "changed",
    x => x.terminal.worktreePath = "/",
    x => x.worker.worktreeId = "other",
    x => x.dispatch.hostScope.kind = "ssh",
    x => x.observation.exactWorker = false,
    x => x.observation.status = "unverifiable",
    x => x.dispatch.capabilityRevokedAt = "revoked",
  ];
  for (const mutate of mutations) {
    const { call, live, calls } = fixture();
    mutate(live);
    await expect(accept(call, pointer, terminal, cwd)).rejects.toThrow();
    expect(calls).toEqual(["worker-show"]);
  }
});

test("reject a substituted brief or a revoked dispatch while receiving the assignment", async () => {
  const { call, live, brief } = fixture();
  brief.preamble = envelope.replace("ctx_example", "ctx_other") + task;
  await expect(accept(call, pointer, terminal, cwd)).rejects.toThrow("inconsistent");
  brief.preamble = envelope + task;
  await expect(accept(async args => {
    if (args[1] === "brief") live.dispatch.capabilityRevokedAt = "now";
    return call(args);
  }, pointer, terminal, cwd)).rejects.toThrow("changed during delivery");
});

test("the local Orca pane must match the stable leaf even after a tab move", async () => {
  const { call, live } = fixture();
  const previous = new Map(
    ["ORCA_TERMINAL_HANDLE", "ORCA_AGENT_PANE", "ORCA_PANE_KEY"].map(key => [key, process.env[key]] as const),
  );
  try {
    const leaf = crypto.randomUUID();
    live.terminal.leafId = leaf;
    live.dispatch.assigneePaneKey = "before:" + leaf;
    process.env.ORCA_TERMINAL_HANDLE = terminal;
    process.env.ORCA_PANE_KEY = live.dispatch.assigneePaneKey;
    delete process.env.ORCA_AGENT_PANE;
    const { assignment } = await accept(call, pointer, terminal, cwd);
    live.terminal.tabId = "after";
    expect(await verify(call, assignment, cwd)).toBe("active");
    process.env.ORCA_PANE_KEY = "tab:" + crypto.randomUUID();
    expect(await verify(call, assignment, cwd)).toBe("revoked");
    delete process.env.ORCA_PANE_KEY;
    process.env.ORCA_AGENT_PANE = "tab:" + crypto.randomUUID();
    await expect(accept(call, pointer, terminal, cwd)).rejects.toThrow("no longer active");
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("revalidate attempt identity separately from settlement and uncertain liveness", async () => {
  const { call, live } = fixture();
  const { assignment } = await accept(call, pointer, terminal, cwd);
  const state = () => verify(call, assignment, cwd);
  live.dispatch.processIncarnation = "second";
  expect(await state()).toBe("revoked");
  live.dispatch.processIncarnation = "first";
  live.observation.status = "unverifiable";
  await expect(state()).rejects.toThrow("could not verify");
  live.dispatch.status = "completed";
  live.worker.state = "succeeded";
  live.worker.stage = "settled";
  expect(await state()).toBe("settled");
  live.dispatch.status = "failed";
  live.worker.state = "failed";
  expect(await state()).toBe("settled");
  live.worker.stage = "launch";
  expect(await state()).toBe("revoked");
  live.worker.state = "stopped";
  expect(await state()).toBe("revoked");
});

test("Orca supplies a session address for Chat and a separate resource handle for Chat workers", () => {
  const sessionId = crypto.randomUUID();
  const address = "orca_session_id:" + sessionId;
  const chat = { ORCA_AGENT_SESSION_ID: sessionId, ORCA_STRUCTURED_SESSION: "1" };
  expect(identity(chat)).toEqual({ terminal: address, pane: address, sessionId });
  expect(identity({ ...chat, ORCA_TERMINAL_HANDLE: "structworker_example" })).toEqual({
    terminal: "structworker_example", pane: address, sessionId,
  });
  expect(identity({ ORCA_TERMINAL_HANDLE: terminal }).terminal).toBe(terminal);
  for (const env of [
    { ORCA_TERMINAL_HANDLE: "structworker_example" }, { ORCA_AGENT_SESSION_ID: sessionId },
    { ...chat, ORCA_TERMINAL_HANDLE: terminal }, { ...chat, ORCA_AGENT_SESSION_ID: "term_example" },
    { ...chat, ORCA_AGENT_SESSION_ID: sessionId + " --bad" },
  ]) expect(identity(env).terminal).toBe("");
});

test("Chat verifies a live local session, dispatch and checkout without a terminal projection", async () => {
  const sessionId = crypto.randomUUID();
  const address = "orca_session_id:" + sessionId;
  const handle = "structworker_example";
  const env = { ORCA_AGENT_SESSION_ID: sessionId, ORCA_STRUCTURED_SESSION: "1", ORCA_TERMINAL_HANDLE: handle };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  try {
    const { live, brief } = fixture();
    const header = envelope.replace(terminal, address)
      .replace("=== CLI COMMANDS ===", "Your Orca session ID is: " + address + "\n=== CLI COMMANDS ===");
    const dispatch = { ...live.dispatch, assigneeHandle: handle, processIncarnation: "structured:" + sessionId };
    const worker = { ...live.worker, agentTerminalHandle: handle };
    const caller = { live: true, orcaSessionId: address };
    const worktree = { id: worker.worktreeId, hostId: "local", path: cwd };
    const routes: Record<string, unknown> = {
      "orchestration worker-show": { dispatch, worker, observation: live.observation, terminal: null },
      "orchestration brief": { ...brief, preamble: header + task },
      status: { caller }, "worktree current": { worktree },
    };
    const calls: string[] = [];
    async function call(args: string[]) {
      const op = args.slice(0, 2).join(" ");
      calls.push(op);
      if (!routes[op]) throw Error("Unexpected command");
      return routes[op];
    }
    await expect(accept(call, header.replace(address, address + "_other") + task, handle, cwd)).rejects.toThrow();
    expect(calls).toEqual([]);
    const result = await accept(call, header + "Edited", handle, cwd);
    expect(result.task).toBe(task);
    expect(result.assignment).toMatchObject({ sessionId, terminal: handle, worktreeId: worker.worktreeId });
    expect(calls.filter(op => op === "orchestration brief")).toHaveLength(1);
    const check = () => verify(call, result.assignment, cwd);
    caller.live = false;
    await expect(check()).rejects.toThrow("live Chat");
    caller.live = true;
    caller.orcaSessionId = address + "_other";
    expect(await check()).toBe("revoked");
    caller.orcaSessionId = address;
    worktree.path = "/";
    expect(await check()).toBe("revoked");
    worktree.path = cwd;
    worker.worktreeId = "other";
    expect(await check()).toBe("revoked");
    worker.worktreeId = worktree.id;
    dispatch.processIncarnation = "structured:" + crypto.randomUUID();
    await expect(accept(call, header, handle, cwd)).rejects.toThrow("no longer active");
    expect(calls.filter(op => op === "orchestration brief")).toHaveLength(1);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
