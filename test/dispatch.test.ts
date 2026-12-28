import { expect, test } from "bun:test";
import { projects, launch, refresh, type Worker } from "../src/dispatch";
const job = { taskTitle: "Trace", keepOpen: false, task: "--help $HOME\n!echo test\n@task" };
const selector = "identity:wt2:local:test";
const tree = {
  id: "repo::/example", repoId: "repo", hostId: "local", path: "/example's $dir", branch: "refs/heads/main",
  identity: { key: "wt2:local:test", executionHostId: "local" },
  address: { environment: "local", worktree: selector },
};
const terminal = {
  handle: "term_test", worktreeId: tree.id, worktreePath: tree.path, incarnationId: "proc",
  connected: true, agentIdentity: "omp", executionHostId: "local",
};
const receipt = {
  dispatchId: "ctx_one", runId: "run_one", taskId: "task_one", state: "ready", stage: "injected",
  mode: { mode: "terminal", preferred: "structured" }, launch: { effective: { agent: "omp" } },
};
const setup = { repoId: tree.repoId, setupState: "ready", hostId: "local", displayName: "tern" };
const observation = {
  observation: { exactWorker: true, status: "live" },
  dispatch: { id: receipt.dispatchId, taskId: receipt.taskId, runId: receipt.runId, assigneeHandle: terminal.handle },
  worker: { dispatchId: receipt.dispatchId, state: "ready", agentTerminalHandle: terminal.handle, worktreeId: tree.id },
  terminal,
};
const chat = {
  observation: { exactWorker: true, status: "live", addressable: true },
  dispatch: { ...observation.dispatch, assigneeHandle: "structworker_chat" },
  worker: { ...observation.worker, agentTerminalHandle: "structworker_chat",
    startOptions: { launch: { effective: { agent: "omp" } } } },
  terminal: null,
};

function fixture(overrides: Record<string, unknown> = {}) {
  const calls: string[][] = [];
  const worker: Worker = { state: "reserved" };
  const update = (patch: Partial<Worker>) => { Object.assign(worker, patch); };
  const routes: Record<string, unknown> = {
    "project setups": { setups: [setup] },
    "worktree list": { worktrees: [tree] },
    "worktree show": { worktree: tree },
    "orchestration run-current": { run: null },
    "orchestration worker-start": receipt,
    "orchestration worker-show": observation,
    ...overrides,
  };
  async function call(args: string[]) {
    calls.push(args);
    const response = routes[args.slice(0, 2).join(" ")];
    if (response instanceof Error) throw response;
    if (!response) throw Error("Unexpected call " + args[1]);
    return response;
  }
  async function start(nested = false, keepOpen = false) {
    const [target] = await projects(call);
    return launch(call, target, { ...job, keepOpen }, { runId: "run_one", creator: nested ? "ctx_parent" : undefined }, update);
  }
  return { calls, worker, call, start };
}

test("a new branch cannot implicitly join the terminal's previous Run", async () => {
  const { call, calls } = fixture({ "orchestration run-current": { run: { id: "run_old" } } });
  const [target] = await projects(call);
  await expect(launch(call, target, job, {}, () => {})).rejects.toThrow("fresh Orca Run");
  expect(calls.some(args => args[0] === "terminal" || args[1] === "worker-start")).toBeFalse();
});

test("only existing local checkouts, distinct links, no inspection of project files", async () => {
  const second = { ...tree, id: "two", path: "/two", branch: "refs/heads/other", identity: { ...tree.identity, key: "id2" } };
  const { call, calls } = fixture({ "worktree list": { worktrees: [
    tree, { ...tree, isArchived: true }, { ...tree, hostId: "ssh" }, second,
    { ...tree, taskFolderMembers: [{}] }, { ...tree, path: "relative" }, { ...tree, isBare: true },
    { ...tree, path: "/a\rtitle" }, { ...tree, identity: { ...tree.identity, executionHostId: "ssh" } },
  ] } });
  const targets = await projects(call);
  expect(calls.map(c => c.slice(0, 2))).toEqual([["project", "setups"], ["worktree", "list"]]);
  expect(targets.map(t => [t.name, t.checkout, t.assign])).toEqual([
    ["tern", "main", "orca://projects/tern/workers"], ["tern", "other", "orca://projects/tern-2/workers"],
  ]);
});

test("refreshing the list never repoints an old link at another checkout", async () => {
  const aliases = new Map<string, string>();
  const other = { ...tree, id: "two", path: "/two", identity: { ...tree.identity, key: "id2" } };
  const all = fixture({ "worktree list": { worktrees: [tree, other] } });
  const [first, second] = await projects(all.call, aliases);
  const changed = fixture({ "worktree list": { worktrees: [other, { ...tree, branch: "new" }] } });
  const updates = await projects(changed.call, aliases);
  expect(updates.find(t => t.path === other.path)?.assign).toBe(second.assign);
  expect(updates.some(t => t.assign === first.assign)).toBeFalse();
});

test("Orca chooses the actual surface and retains a requested CLI worker without shell commands", async () => {
  const { calls, worker, start } = fixture({ "orchestration worker-start": { ...receipt, keptOpen: true } });
  await start(false, true);
  expect(calls.map(c => c[1])).toEqual(["setups", "list", "show", "worker-start", "worker-show"]);
  expect(calls.at(-2)).toEqual(["orchestration", "worker-start", "--agent", "omp", "--worktree", selector,
    "--run", "run_one", "--keep-open",
    "--spec=" + job.task, "--task-title=Trace", "--full"]);
  expect(worker).toMatchObject({ state: "dispatched", runId: receipt.runId, dispatchId: receipt.dispatchId,
    mode: "terminal", terminal: terminal.handle, keptOpen: true });
  expect(worker.warning).toBeUndefined();
});

test("Chat agents run on both levels with native identity, checkout and release semantics", async () => {
  for (const nested of [false, true]) {
    const creatorDispatchId = nested ? "ctx_parent" : undefined;
    const { call, calls, worker } = fixture({
      "orchestration worker-start": { ...receipt, mode: { mode: "structured" } },
      "orchestration worker-show": { ...chat, dispatch: { ...chat.dispatch, creatorDispatchId } },
    });
    const [target] = await projects(call);
    await launch(call, target, job, { runId: nested ? "run_one" : undefined, creator: creatorDispatchId }, patch => Object.assign(worker, patch));
    expect(calls.at(-2)).toEqual(["orchestration", "worker-start", "--agent", "omp", "--worktree", selector,
      "--spec=" + job.task, "--task-title=Trace", "--full"]);
    expect(calls.filter(c => c[1] === "run-current")).toHaveLength(nested ? 0 : 1);
    expect(worker).toMatchObject({ mode: "structured", terminal: "structworker_chat", state: "dispatched" });
    expect(worker.keptOpen).toBeUndefined();
  }
});

test("unconfirmed keep-open warns without starting the worker twice", async () => {
  const { start, worker, calls } = fixture();
  await start(false, true);
  expect(worker).toMatchObject({ state: "dispatched", keptOpen: false });
  expect(worker.warning).toContain("keepOpen");
  expect(calls.filter(c => c[1] === "worker-start")).toHaveLength(1);
});

test("helper dispatch goes through Orca's own agent, depth and Run selection", async () => {
  const { start, calls, worker } = fixture({
    "orchestration worker-show": { ...observation, dispatch: { ...observation.dispatch, creatorDispatchId: "ctx_parent" } },
  });
  await start(true);
  expect(calls.some(c => c[0] === "terminal")).toBeFalse();
  expect(calls.at(-2)).toEqual(["orchestration", "worker-start", "--agent", "omp", "--worktree", selector,
    "--spec=" + job.task, "--task-title=Trace", "--full"]);
  expect(calls.at(-1)).toEqual(["orchestration", "worker-show", "--dispatch", receipt.dispatchId, "--full"]);
  expect(worker).toMatchObject({ creator: "ctx_parent", terminal: terminal.handle, state: "dispatched" });
});

test("wrong helper creator, checkout, agent or surface never authorizes a fresh start", async () => {
  const live = { ...observation, dispatch: { ...observation.dispatch, creatorDispatchId: "ctx_parent" } };
  for (const overrides of [
    { "orchestration worker-show": observation },
    { "orchestration worker-show": { ...live, worker: { ...live.worker, worktreeId: "other" } } },
    { "orchestration worker-show": { ...live, terminal: null } },
    { "orchestration worker-show": { ...live, observation: { exactWorker: false, status: "unverifiable" } } },
    { "orchestration worker-show": { ...live, terminal: { ...terminal, agentIdentity: "other" } } },
    { "orchestration worker-start": { ...receipt, mode: { mode: "structured" } } },
  ]) {
    const { start, worker, calls } = fixture(overrides);
    await expect(start(true)).rejects.toThrow();
    expect(worker).toMatchObject({ state: "outcome_unknown", dispatchId: "ctx_one" });
    expect(calls.filter(c => c[1] === "worker-start")).toHaveLength(1);
  }
});

test("stale targets prevent dispatch", async () => {
  for (const overrides of [
    { "worktree show": { worktree: { ...tree, branch: "refs/heads/other" } } },
    { "worktree show": { worktree: { ...tree, address: { ...tree.address, environment: "remote" } } } },
  ]) {
    const { start, calls } = fixture(overrides);
    await expect(start()).rejects.toThrow();
    expect(calls.some(c => c[1] === "worker-start")).toBeFalse();
  }
});

test("an unverified agent, Chat or terminal does not authorize another launch", async () => {
  for (const live of [
    { ...chat, terminal },
    { ...chat, worker: { ...chat.worker, worktreeId: "other" } },
    { ...chat, worker: { ...chat.worker, startOptions: {} } },
    { ...chat, worker: { ...chat.worker, startOptions: { agent: "codex" } } },
    { ...chat, dispatch: { ...chat.dispatch, assigneeHandle: "structworker_other" } },
    { ...chat, observation: { exactWorker: false, status: "live" } },
    { ...chat, observation: { exactWorker: true, status: "unverifiable" } },
    { ...chat, observation: { ...chat.observation, addressable: false } },
    ...[{ agentIdentity: "codex" }, { handle: "term_other" }, { worktreeId: "other" },
      { executionHostId: "remote" }, { connected: false }].map(change => ({ ...observation, terminal: { ...terminal, ...change } })),
  ]) {
    const { start, calls, worker } = fixture({
      "orchestration worker-start": { ...receipt, mode: undefined },
      "orchestration worker-show": live,
    });
    await expect(start()).rejects.toThrow();
    expect(worker).toMatchObject({ dispatchId: "ctx_one", state: "outcome_unknown" });
    expect(calls.filter(c => c[1] === "worker-start")).toHaveLength(1);
  }
});

test("revoked and superseded assignments cannot remain live message targets", async () => {
  for (const change of [
    { dispatch: { ...chat.dispatch, capabilityRevokedAt: "now" } },
    { dispatch: { ...chat.dispatch, followedBy: "ctx_next" } },
    { handedOnTo: "ctx_next" },
  ]) {
    const { call } = fixture({ "orchestration worker-show": { ...chat, ...change } });
    const worker = { ...receipt, mode: "structured" as const, worktreeId: tree.id };
    expect(await refresh(call, worker)).toMatchObject({ state: "stopped" });
  }
});

test("uncertain start retains its receipt, refresh cannot adopt a different dispatch", async () => {
  const { start, call, calls, worker } = fixture({
    "orchestration worker-start": { ...receipt, state: "outcome_unknown", failedStage: "injection" },
    "orchestration worker-show": {
      dispatch: { id: receipt.dispatchId, taskId: receipt.taskId, runId: receipt.runId, progressNote: "review" },
      worker: { dispatchId: receipt.dispatchId, stage: "settled", state: "succeeded" },
    },
  });
  await start();
  expect(worker).toMatchObject({ stage: "injection", mode: "terminal", dispatchId: "ctx_one", state: "outcome_unknown" });
  expect(await refresh(call, worker)).toMatchObject({ state: "succeeded", progress: "review" });
  await expect(refresh(call, { ...worker, runId: "other" })).rejects.toThrow();
  expect(calls.filter(c => c[1] === "worker-start")).toHaveLength(1);
});

test("recover a lost start response by request ID without repeating the mutation", async () => {
  const { start, call, calls, worker } = fixture({
    "orchestration worker-start": Object.assign(new Error("lost"), { requestId: "req" }),
    "orchestration request-show": {
      requestId: "req", method: "orchestration.workerStart", state: "completed", receipt,
    },
  });
  await expect(start()).rejects.toThrow("lost");
  expect(worker.state).toBe("outcome_unknown");
  expect(await refresh(call, worker)).toMatchObject({ dispatchId: receipt.dispatchId, state: "dispatched" });
  expect(calls.filter(c => c[1] === "worker-start")).toHaveLength(1);
});

test("recovery confirms keep-open only for the same retained dispatch", async () => {
  for (const ownerDispatchId of [receipt.dispatchId, "ctx_other"]) {
    const { start, call, calls, worker } = fixture({
      "orchestration worker-start": Object.assign(new Error("lost"), { requestId: "req" }),
      "orchestration request-show": {
        requestId: "req", method: "orchestration.workerStart", state: "completed", receipt,
      },
      "orchestration worker-show": { ...observation, terminalResource: {
        ownerDispatchId, releaseState: "retained", retainedReason: "user_requested",
      } },
    });
    await expect(start(false, true)).rejects.toThrow("lost");
    const recovered = await refresh(call, worker);
    expect(recovered.keptOpen).toBe(ownerDispatchId === receipt.dispatchId);
    expect(!!recovered.warning).toBe(!recovered.keptOpen);
    expect(calls.filter(c => c[1] === "worker-start")).toHaveLength(1);
  }
});

test("a pending Dispatch does not accept clarifications even when its resource is ready", async () => {
  const { call } = fixture({ "orchestration worker-show": {
    ...observation, dispatch: { ...observation.dispatch, status: "pending" },
  } });
  expect((await refresh(call, { ...receipt, mode: "terminal", worktreeId: tree.id })).state).toBe("starting");
});

test("recover accepted pending request and honor settled dispatch even if agent still says ready", async () => {
  const { call } = fixture({
    "orchestration request-show": {
      requestId: "req", method: "orchestration.workerStart", state: "pending",
      receipt: { accepted: { dispatchId: receipt.dispatchId } },
    },
    "orchestration worker-show": {
      dispatch: { id: receipt.dispatchId, taskId: receipt.taskId, runId: receipt.runId, status: "completed" },
      worker: { dispatchId: receipt.dispatchId, state: "ready" },
    },
  });
  expect(await refresh(call, { state: "outcome_unknown", requestId: "req" })).toMatchObject({
    state: "succeeded", dispatchId: receipt.dispatchId, runId: receipt.runId, taskId: receipt.taskId,
  });
});

const child = { ...tree, id: "repo::/child", path: "/child", branch: "refs/heads/team/created" };
const effects = [{ kind: "worktree", action: "created_child", id: child.id, hostScope: { kind: "local" } }];
const inChild = {
  ...observation, worker: { ...observation.worker, worktreeId: child.id, effects },
  terminal: { ...terminal, worktreeId: child.id, worktreePath: child.path },
};

test("a lost child start is recovered from the same request without repeating creation", async () => {
  for (const state of ["pending", "completed"]) {
    const { call, calls, worker } = fixture({
      "orchestration worker-start": Object.assign(new Error("lost"), { requestId: "req" }),
      "orchestration request-show": {
        requestId: "req", method: "orchestration.workerStart", state,
        receipt: state === "pending" ? { accepted: { dispatchId: receipt.dispatchId } } : { ...receipt, effects },
      },
      "orchestration worker-show": inChild,
    });
    const [target] = await projects(call);
    let timeout;
    await expect(launch((args, ms) => {
      if (args[1] === "worker-start") timeout = ms;
      return call(args);
    }, target, { ...job, worktree: "new-child", timeoutMs: 180_000 }, {},
    patch => Object.assign(worker, patch))).rejects.toThrow("lost");
    expect(timeout).toBeGreaterThanOrEqual(230_000);
    const status = await refresh(async args => args.at(-1) === "id:" + child.id ? { worktree: child } : call(args), worker);
    expect(status).toMatchObject({ state: "dispatched", worktreeId: child.id, checkout: "team/created" });
    expect(calls.filter(args => args[1] === "worker-start")).toHaveLength(1);
  }
});

test("an already completed nested child still verifies its actual checkout", async () => {
  const { call, calls, worker } = fixture({
    "orchestration worker-start": { ...receipt, effects, workerOutcome: "succeeded" },
    "orchestration worker-show": { ...inChild, dispatch: {
      ...inChild.dispatch, creatorDispatchId: "ctx_parent", status: "completed",
    } },
  });
  const [target] = await projects(call);
  let saved: Worker | undefined;
  await launch(async args => {
    if (args[1] === "worker-show") expect(saved).toMatchObject({
      worktreeId: child.id, dispatchId: receipt.dispatchId, state: "outcome_unknown",
    });
    return args.at(-1) === "id:" + child.id ? { worktree: child } : call(args);
  }, target, { task: "Review", worktree: "new-child" }, {
    runId: receipt.runId, creator: "ctx_parent", save: async () => { saved = structuredClone(worker); },
  }, patch => Object.assign(worker, patch));
  expect(worker).toMatchObject({ state: "succeeded", worktreeId: child.id, checkout: "team/created" });
  expect(calls.find(args => args[1] === "worker-start")).toEqual(["orchestration", "worker-start", "--agent", "omp",
    "--worktree", "new-child", "--repo", "id:repo", "--spec=Review", "--full"]);
});

test("a child must match a single creation effect and a new local checkout in the selected repo", async () => {
  const worker: Worker = { state: "outcome_unknown", dispatchId: receipt.dispatchId,
    child: { repoId: tree.repoId, sourceId: tree.id } };
  for (const worktree of [tree, { ...child, repoId: "other" }, { ...child, hostId: "remote" }, { ...child, isArchived: true }]) {
    const { call } = fixture({ "worktree show": { worktree }, "orchestration worker-show": inChild });
    await expect(refresh(call, worker)).rejects.toThrow("child");
  }
  for (const evidence of [[], [...effects, ...effects], [{ ...effects[0], id: tree.id }]]) {
    const { call } = fixture({ "orchestration worker-show": {
      ...inChild, worker: { ...inChild.worker, effects: evidence },
    } });
    await expect(refresh(call, worker)).rejects.toThrow("child");
  }
});
