import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { Call } from "./cli";
import { diagnostic, visible } from "./view";

export type Target = {
  name: string;
  repoId: string;
  checkout: string;
  assign: string;
  worktreeId: string;
  selector: string;
  path: string;
  branch: string;
};
export type Worker = {
  state: string;
  mode?: "terminal" | "structured";
  keptOpen?: boolean;
  warning?: string;
  stage?: string;
  reason?: string;
  progress?: string;
  terminal?: string;
  worktreeId?: string;
  child?: { repoId: string; sourceId: string };
  checkout?: string;
  runId?: string;
  taskId?: string;
  dispatchId?: string;
  requestId?: string;
  creator?: string;
};

const plain = (s: unknown): s is string => typeof s === "string" && !!s.trim() && !/\p{Cc}/u.test(s);

// Use worktree list rather than ps, which also includes unrelated agent conversations.
export async function projects(call: Call, aliases = new Map<string, string>()): Promise<Target[]> {
  const [{ setups }, page] = await Promise.all([
    call(["project", "setups", "--host", "local"]),
    call(["worktree", "list", "--limit", "256"]),
  ]);
  if (page.truncated) throw new Error("Orca returned a partial checkout list (limit 256).");
  const names = new Map<string, string>();
  for (const setup of setups) {
    if (setup.hostId === "local" && setup.setupState === "ready" && plain(setup.repoId) && plain(setup.displayName)) {
      names.set(setup.repoId, setup.displayName);
    }
  }
  const entries: Target[] = [];
  const keys = new Set<string>();
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const tree of page.worktrees) {
    const name = names.get(tree.repoId);
    const key = tree.identity?.key;
    if (!name || tree.hostId !== "local" || tree.identity?.executionHostId !== "local" ||
        tree.isArchived || tree.isBare || tree.taskFolderMembers?.length || !plain(tree.id) ||
        !plain(key) || !plain(tree.path) || !isAbsolute(tree.path)) continue;
    if (keys.has(key)) throw new Error("Ambiguous Orca checkout identity. Refresh the project list.");
    keys.add(key);
    const branch = tree.branch ?? "";
    if (typeof branch !== "string") continue;
    const checkout = branch.replace(/^refs\/heads\//, "") || tree.displayName;
    if (!plain(checkout)) continue;
    const label = name + "\0" + checkout;
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
    entries.push({
      name, repoId: tree.repoId, checkout, assign: "", worktreeId: tree.id, selector: "identity:" + key, path: tree.path, branch,
    });
  }
  // Never reuse a previous link for a different checkout after a refresh.
  const links = new Set(aliases.values());
  for (const target of entries.sort((a, b) => a.worktreeId.localeCompare(b.worktreeId))) {
    if (duplicates.has(target.name + "\0" + target.checkout)) target.checkout = target.path;
    const key = [target.selector, target.repoId, target.worktreeId, target.branch, target.path, target.name].join("\0");
    let alias = aliases.get(key);
    if (!alias) {
      const slug = visible(target.name).replace(/[^\w.-]/g, "-");
      const base = /^\w/.test(slug) ? slug : "project-" + slug;
      alias = base;
      for (let i = 2; links.has(alias); i++) alias = base + "-" + i;
      links.add(alias);
      aliases.set(key, alias);
    }
    target.assign = "orca://projects/" + alias + "/workers";
  }
  return entries;
}

// "current" resolves the caller's directory. It is independent of the focused tab.
// A missing or ambiguous identity must not stop discovery or change a launch URL.
export async function currentTarget(call: Call, targets: Target[], cwd: string, assignedId?: string) {
  if (!targets.length) return;
  try {
    const { worktree: tree } = await call(["worktree", "current"], 2_000);
    if (!tree || tree.hostId !== "local" || tree.isArchived || tree.isBare ||
        (assignedId && tree.id !== assignedId) ||
        (process.env.ORCA_WORKTREE_ID && tree.id !== process.env.ORCA_WORKTREE_ID)) return;
    const matches = targets.filter(t => t.worktreeId === tree.id);
    const [target] = matches;
    if (matches.length !== 1 || target.repoId !== tree.repoId || target.path !== tree.path ||
        target.branch !== (tree.branch ?? "") || tree.address?.environment !== "local" ||
        tree.address.worktree !== target.selector) return;
    const subdir = relative(realpathSync(target.path), realpathSync(cwd));
    if (isAbsolute(subdir) || subdir === ".." || subdir.startsWith(".." + sep)) return;
    return target;
  } catch {
    // Older Orca versions or a directory outside an indexed workspace.
    return;
  }
}

async function verifyTarget(call: Call, target: Target) {
  const { worktree: tree } = await call(["worktree", "show", "--worktree", target.selector]);
  if (tree?.id !== target.worktreeId || tree.repoId !== target.repoId || tree.hostId !== "local" || tree.isArchived || tree.isBare ||
      tree.path !== target.path || (tree.branch ?? "") !== target.branch ||
      tree.address?.environment !== "local" || tree.address.worktree !== target.selector) {
    throw new Error("Checkout changed. Read orca://projects again and choose a current target.");
  }
}

// Orca creates a new worktree under the caller's workspace. The listed
// checkout identifies the repository, never the ID of the new worktree.
function childId(effects: unknown) {
  if (!Array.isArray(effects)) return;
  const created = effects.filter(e => e?.kind === "worktree" && e.action === "created_child");
  if (!created.length) return;
  const [effect] = created;
  // Effect hostScope can be serialized. Verify locality on the dispatch
  // and resolved worktree instead of interpreting that transport field.
  if (created.length !== 1 || !plain(effect.id)) {
    throw new Error("Orca returned an ambiguous child worktree.");
  }
  return effect.id as string;
}

type Update = (patch: Partial<Worker>) => void;

function modeOf(handle: unknown): Worker["mode"] {
  if (!plain(handle)) return;
  if (/^term_[\w-]+$/.test(handle)) return "terminal";
  if (/^(?:structworker_|orca_session_id:)[\w.-]+$/.test(handle)) return "structured";
}

function stateOf(value: string) {
  if (value === "ready") return "dispatched";
  if (value === "start_unknown") return "outcome_unknown";
  return value;
}

function retention(keptOpen?: boolean) {
  return {
    keptOpen,
    warning: keptOpen === false ? "Orca did not confirm keepOpen. The worker may close after reporting." : undefined,
  };
}

function receiptPatch(receipt: any, expectedRun?: string, keepOpen = false): Worker {
  const { dispatchId, taskId, state } = receipt;
  const runId = receipt.runId ?? receipt.run?.id;
  if (![dispatchId, runId, taskId, state].every(plain)) throw new Error("Incomplete Orca dispatch receipt.");
  if (expectedRun && runId !== expectedRun) throw new Error("Unexpected Run in Orca receipt.");
  const mode = receipt.mode?.mode;
  return {
    dispatchId, runId, taskId,
    mode: mode === "terminal" || mode === "structured" ? mode : undefined,
    ...retention(receipt.keptOpen === true ? true : keepOpen ? false : undefined),
    state: stateOf(receipt.workerOutcome ?? state),
    stage: receipt.failedStage ?? (receipt.workerOutcome === "failed" || receipt.workerOutcome === "succeeded"
      ? "settled" : receipt.stage),
    reason: receipt.lastError || receipt.warning ? diagnostic(receipt.lastError ?? receipt.warning) : undefined,
  };
}

// Orca adds 50s to its readiness budget for the CLI transport.
const maxTimer = 2_147_483_647;
export function launchOptions(z: ExtensionAPI["zod"]) {
  const line = z.string().trim().min(1).regex(/^[^\p{Cc}]+$/u);
  return z.object({
    task: z.string().max(64_000).regex(/\S/).regex(/^[^\0]+$/),
    worktree: z.literal("new-child").optional(),
    name: line.optional(),
    baseBranch: z.string().regex(/^(?!-)[^\s\p{Cc}]+$/u).optional(),
    displayName: line.optional(),
    comment: z.string().min(1).regex(/^[^\0]+$/).optional(),
    setup: z.enum(["run", "skip", "inherit"]).optional(),
    taskTitle: line.optional(),
    model: line.max(512).optional(),
    effort: line.max(512).optional(),
    timeoutMs: z.number().int().positive().max(maxTimer - 50_000).optional(),
    keepOpen: z.boolean().optional(),
  }).strict();
}

export async function launch(
  call: Call, target: Target, job: ReturnType<typeof launchOptions>["_output"],
  { creator, runId, save }: { creator?: string; runId?: string; save?: () => Promise<void> }, update: Update,
) {
  const child = job.worktree === "new-child" ? { repoId: target.repoId, sourceId: target.worktreeId } : undefined;
  const binding = { child, worktreeId: child ? undefined : target.worktreeId, creator, runId };
  update({ ...binding, state: "starting", stage: "target" });
  await verifyTarget(call, target);
  if (!creator && !runId) {
    // Orca automatically joins the Run bound to a reused coordinator.
    // A new OMP branch has no authority over that Run's previous assignments.
    const current = await call(["orchestration", "run-current", "--full"]);
    if (current?.run !== null) throw new Error("Cannot establish a fresh Orca Run here. Open a new Orca session or resume the original OMP session.");
  }
  // Orca selects Chat or CLI, controls retention and applies its own depth limit.
  const args = ["orchestration", "worker-start", "--agent", "omp", "--worktree", child ? "new-child" : target.selector];
  const option = (flag: string, value?: string | number) => {
    if (value !== undefined) args.push("--" + flag + "=" + value);
  };
  if (child) {
    args.push("--repo", "id:" + child.repoId);
    option("name", job.name);
    option("base-branch", job.baseBranch);
    option("display-name", job.displayName);
    option("comment", job.comment);
    option("setup", job.setup);
  }
  if (!creator && runId) args.push("--run", runId);
  if (job.keepOpen) args.push("--keep-open");
  option("model", job.model);
  option("effort", job.effort);
  option("timeout-ms", job.timeoutMs);
  option("spec", job.task);
  option("task-title", job.taskTitle);
  args.push("--full");
  update({ stage: "worker_start", state: "outcome_unknown" });
  let receipt;
  try {
    receipt = await call(args, Math.min(maxTimer, (job.timeoutMs ?? 60_000) + 60_000));
  } catch (error) {
    if (error instanceof Error && "requestId" in error && plain(error.requestId)) {
      update({ requestId: error.requestId, ...retention(job.keepOpen ? false : undefined) });
    }
    throw error;
  }
  const patch = receiptPatch(receipt, runId, job.keepOpen || receipt.keepOpenByDefault === true);
  // Preserve the receipt before verification. A failed read cannot undo a start.
  update({ ...patch, state: "outcome_unknown" });
  if (child) {
    patch.worktreeId = childId(receipt.effects);
    update({ worktreeId: patch.worktreeId });
  }
  const agent = receipt.launch?.effective?.agent ?? receipt.launch?.requested?.agent;
  if ((agent && agent !== "omp") || (receipt.mode?.mode && !patch.mode)) {
    throw new Error("Unexpected Orca worker launch. Inspect the existing worker in Orca.");
  }
  if (!["dispatched", "unsupervised"].includes(patch.state) && !(child && patch.state === "succeeded")) return update(patch);
  await save?.();
  try {
    update(await refresh(call, { ...binding, ...patch }));
  } catch (error) {
    // A verification failure is never a refusal of the preceding launch.
    throw new Error(error instanceof Error ? error.message : "Could not verify the new Orca worker.");
  }
}

// Recovery reads only. Silence and lost receipts never authorize another start.
export async function refresh(call: Call, worker: Worker): Promise<Partial<Worker>> {
  let dispatchId = worker.dispatchId;
  let runId = worker.runId;
  let taskId = worker.taskId;
  let mode = worker.mode;
  let keptOpen = worker.keptOpen;
  let { worktreeId, checkout } = worker;
  if (!dispatchId) {
    if (!worker.requestId) return {};
    const request = await call(["orchestration", "request-show", "--request", worker.requestId, "--full"]);
    if (request.requestId !== worker.requestId || request.method !== "orchestration.workerStart" || !request.receipt) return {};
    if (request.state === "completed") {
      ({ dispatchId, runId, taskId, mode } = receiptPatch(request.receipt, runId));
      if (worker.child) worktreeId = childId(request.receipt.effects);
      if (request.receipt.keptOpen === true) keptOpen = true;
    } else if (request.state === "pending") {
      dispatchId = request.receipt.accepted?.dispatchId;
    }
  }
  if (!plain(dispatchId)) return {};
  const { dispatch, worker: live, terminal, observation, terminalResource, handedOnTo } = await call([
    "orchestration", "worker-show", "--dispatch", dispatchId, "--full",
  ]);
  if (dispatch?.id !== dispatchId || live?.dispatchId !== dispatchId ||
      !plain(dispatch.runId) || !plain(dispatch.taskId) || !plain(live.state) ||
      (runId && dispatch.runId !== runId) || (taskId && dispatch.taskId !== taskId) ||
      (dispatch.creatorDispatchId ?? undefined) !== worker.creator ||
      (dispatch.hostScope && dispatch.hostScope.kind !== "local") ||
      (live.worktreeId && worktreeId && live.worktreeId !== worktreeId) ||
      (terminal?.worktreeId && worktreeId && terminal.worktreeId !== worktreeId) ||
      (worker.terminal && dispatch.assigneeHandle && worker.terminal !== dispatch.assigneeHandle)) {
    throw new Error("Orca worker identity changed.");
  }
  // Dispatch settlement is durable even if its terminal is still retained.
  let state = stateOf(live.state);
  if (dispatch.status === "pending" && ["dispatched", "unsupervised"].includes(state)) state = "starting";
  if (dispatch.status === "completed") state = "succeeded";
  if (["failed", "circuit_broken"].includes(dispatch.status) && !["stopped", "abandoned"].includes(state)) {
    state = "failed";
  }
  if ((dispatch.capabilityRevokedAt || dispatch.followedBy || handedOnTo) &&
      !["succeeded", "failed", "abandoned"].includes(state)) state = "stopped";
  const handle = live.agentTerminalHandle;
  const observedMode = modeOf(handle);
  const agent = live.startOptions?.launch?.effective?.agent ?? live.startOptions?.agent;
  if ((agent && agent !== "omp") || (mode && observedMode && observedMode !== mode)) {
    throw new Error("Orca worker agent or surface changed.");
  }
  if (worker.child && !checkout && ["dispatched", "unsupervised", "succeeded"].includes(state)) {
    // A lost start reply can be recovered from the same Dispatch's effects.
    const created = childId(live.effects);
    worktreeId ??= created;
    if (!worktreeId || worktreeId === worker.child.sourceId || (created && created !== worktreeId) ||
        live.worktreeId !== worktreeId || (terminal && terminal.worktreeId !== worktreeId)) {
      throw new Error("Orca could not verify the created child worktree.");
    }
    const { worktree: tree } = await call(["worktree", "show", "--worktree", "id:" + worktreeId]);
    if (tree?.id !== worktreeId || tree.repoId !== worker.child.repoId || tree.hostId !== "local" ||
        tree.isArchived || tree.isBare || !plain(tree.branch)) {
      throw new Error("Orca could not verify the child repository and branch.");
    }
    checkout = tree.branch.replace(/^refs\/heads\//, "");
  }
  if (["dispatched", "unsupervised"].includes(state)) {
    if (!observedMode || dispatch.assigneeHandle !== handle || observation?.exactWorker !== true ||
        observation.status !== "live" || observation.addressable === false ||
        !worktreeId || (live.worktreeId ?? terminal?.worktreeId) !== worktreeId) {
      throw new Error("Could not verify the live Orca worker and checkout.");
    }
    if (observedMode === "structured" ? terminal != null || agent !== "omp" :
        terminal?.handle !== handle || terminal.agentIdentity !== "omp" || terminal.connected === false ||
          (terminal.executionHostId && terminal.executionHostId !== "local")) {
      throw new Error("Could not verify the OMP surface.");
    }
  }
  // --keep-open is a second CLI mutation, outside the workerStart receipt.
  if (terminalResource?.ownerDispatchId === dispatchId && terminalResource.releaseState === "retained" &&
      terminalResource.retainedReason === "user_requested") keptOpen = true;
  return {
    dispatchId, runId: dispatch.runId, taskId: dispatch.taskId, worktreeId, checkout,
    ...retention(keptOpen),
    mode: mode ?? observedMode,
    terminal: worker.terminal ?? (observedMode && dispatch.assigneeHandle === handle ? handle : undefined),
    state, stage: live.stage, progress: dispatch.progressNote ?? undefined,
    reason: live.lastError || dispatch.terminationReason || dispatch.lastFailure
      ? diagnostic(live.lastError ?? dispatch.terminationReason ?? dispatch.lastFailure) : undefined,
  };
}
