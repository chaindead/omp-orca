import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { OrcaWorkerApi } from "orca/worker";

const pkg = "omp-orca";
const { version }: { version: string } = JSON.parse(readFileSync(new URL("./orca-plugin.json", import.meta.url), "utf8"));
const exec = promisify(execFile);
type Action = "auto" | "install" | "update" | "uninstall";
type Receipt = { version: string; stamp: string };
type Pending = { installing: string; previous: Receipt | null };
type Copy = { receipt: Receipt; path: string; manifest: string; enabled: boolean; defaults: boolean };
type State = Receipt | Pending | "external" | "removed" | null;
type Storage = Pick<OrcaWorkerApi["storage"], "get" | "set">;
type Run = (action: string, target?: string, signal?: AbortSignal) => Promise<string>;

async function omp(action: string, target?: string, signal?: AbortSignal) {
  const args = ["plugin", action, ...(target ? [target] : []), "--json"];
  const options = { cwd: homedir(), signal, timeout: 90_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 };
  try {
    return (await exec("omp", args, options)).stdout;
  } catch (error) {
    // Desktop launches on macOS may not inherit the login shell's PATH.
    if (process.platform === "win32" || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    signal?.throwIfAborted();
    return (await exec(join(homedir(), ".local/bin/omp"), args, options)).stdout;
  }
}

async function optional<T>(operation: Promise<T>) {
  try {
    return await operation;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function metadata(path: string) {
  const text = await optional(readFile(path, "utf8"));
  if (text === undefined) return {};
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid OMP metadata");
  return data;
}

// OMP omits missing packages and dangling links from 'list'. Use the active
// profile's diagnostics to find its plugin directory, including XDG layouts.
async function unlisted(run: Run): Promise<"external" | null> {
  const checks = JSON.parse(await run("doctor"));
  const dir = checks.find((check: { name: string }) => check.name === "plugins_directory");
  if (checks.some((check: { name: string }) => check.name === "plugin:" + pkg)) return "external";
  if (dir?.status === "warning" && dir.message === "Not created yet") return null;
  const root = dir?.status === "ok" && dir.message.match(/^Found at (.+)$/)?.[1];
  if (!root || !isAbsolute(root)) throw Error("Unknown OMP plugins directory");
  const [entry, deps, lock, registry] = await Promise.all([
    optional(lstat(join(root, "node_modules", pkg))),
    metadata(join(root, "package.json")),
    metadata(join(root, "omp-plugins.lock.json")),
    metadata(join(root, "installed_plugins.json")),
  ]);
  if (entry || Object.hasOwn(deps.dependencies ?? {}, pkg) || Object.hasOwn(lock.plugins ?? {}, pkg) ||
      Object.hasOwn(lock.settings ?? {}, pkg) || Object.keys(registry.plugins ?? {}).some(id => id.split("@")[0] === pkg)) {
    return "external";
  }
  return null;
}

// A managed npm install pins the exact version. Reinstalling by name can change
// that pin to a range without changing the package files or their timestamps.
async function current(run: Run): Promise<Copy | "external" | null> {
  const { npm, marketplace } = JSON.parse(await run("list"));
  if (!Array.isArray(npm) || !Array.isArray(marketplace)) throw Error("Unexpected OMP plugin list");
  if (marketplace.some(p => p.id?.split("@")[0] === pkg)) return "external";
  const entries = npm.filter(p => p.name === pkg);
  if (!entries.length) return unlisted(run);
  const { path, version, enabled, enabledFeatures } = entries[0];
  if (entries.length !== 1 || typeof path !== "string" || !isAbsolute(path)) return "external";
  const root = dirname(dirname(path));
  if (path !== join(root, "node_modules", pkg) || !(await lstat(path)).isDirectory()) return "external";
  const manifestPath = join(path, "package.json");
  const file = await lstat(manifestPath);
  if (!file.isFile()) return "external";
  const [manifest, deps, lock] = await Promise.all([
    readFile(manifestPath, "utf8"), metadata(join(root, "package.json")), metadata(join(root, "omp-plugins.lock.json")),
  ]);
  const installed = JSON.parse(manifest);
  const record = lock.plugins?.[pkg];
  if (installed.name !== pkg || installed.version !== version || deps.dependencies?.[pkg] !== version ||
      record?.version !== version || typeof version !== "string") return "external";
  const stamp = [path, file.ino, file.birthtimeMs, file.mtimeMs].join(":");
  return {
    receipt: { version, stamp }, path, manifest,
    enabled: enabled === true && record.enabled === true,
    defaults: enabledFeatures === null && record.enabledFeatures === null,
  };
}

function newer(a: string, b: string) {
  const left = a.split(".").map(Number), right = b.split(".").map(Number);
  const i = left.findIndex((n, i) => n !== right[i]);
  return i !== -1 && left[i] > right[i];
}

const key = "extension";
const external = "Managed outside Orca. Check with omp plugin doctor.";
const absent = "Extension removed. Use OMP Orca: Install extension to reinstall.";

function managed(value: unknown): value is Receipt {
  return !!value && typeof value === "object" && "version" in value && typeof value.version === "string" &&
    "stamp" in value && typeof value.stamp === "string";
}

function readState(value: Awaited<ReturnType<Storage["get"]>>): State {
  if (value === null || value === "external" || value === "removed" || managed(value)) return value;
  if (typeof value === "object" && "installing" in value && typeof value.installing === "string" &&
      "previous" in value && (value.previous === null || managed(value.previous))) {
    return { installing: value.installing, previous: value.previous };
  }
  throw Error("Invalid installer receipt");
}

function same(a: Receipt | null, b: Receipt | null) {
  return a?.version === b?.version && a?.stamp === b?.stamp;
}

// Before any change, re-read both OMP's view and the files. Another CLI or
// Orca profile can change them while this worker awaits its own storage.
async function recheck(run: Run, before: Copy | null) {
  const now = await current(run);
  if (now === "external" || !same(before?.receipt ?? null, now?.receipt ?? null) ||
      now?.enabled !== before?.enabled || now?.defaults !== before?.defaults) {
    throw Error("OMP installation changed during setup");
  }
}

export async function reconcile(
  storage: Storage, action: Action, execute: Run, release: string, progress: (text: string) => void, signal?: AbortSignal,
) {
  // Node can start a child even when given an already aborted signal.
  const run: Run = async (command, target) => {
    signal?.throwIfAborted();
    const result = await execute(command, target, signal);
    signal?.throwIfAborted();
    return result;
  };
  signal?.throwIfAborted();
  let saved = readState(await storage.get(key));
  const auto = action === "auto";
  if (auto && (saved === "external" || saved === "removed" || (managed(saved) && !newer(release, saved.version)))) return;

  const found = await current(run);
  signal?.throwIfAborted();
  // An intent cannot distinguish our install from a user's exact version pin.
  // Recheck the last confirmed receipt below. A first install with no files
  // can retry, while a missing previously managed copy stays removed.
  if (saved && typeof saved === "object" && "installing" in saved) {
    saved = saved.previous;
    await storage.set(key, saved);
  }

  if (!found) {
    if (!(auto && saved === null) && action !== "install") {
      await storage.set(key, "removed");
      return auto ? undefined : absent;
    }
  } else {
    if (found === "external" || !managed(saved) || !same(found.receipt, saved)) {
      await storage.set(key, "external");
      return auto ? undefined : external;
    }
    if (action === "uninstall") {
      progress("Removing OMP Orca");
      await recheck(run, found);
      await run("uninstall", pkg);
      if (await current(run)) throw Error("OMP still lists the extension");
      await storage.set(key, "removed");
      return "OMP Orca removed";
    }
    // A reinstall resets OMP's enabled state and custom feature selection.
    if (!found.enabled || !found.defaults) {
      return auto ? undefined : "Keeping your OMP feature settings. Update with OMP.";
    }
    if (!newer(release, found.receipt.version)) return auto ? undefined : "OMP Orca is up to date";
  }

  progress(found ? "Updating OMP Orca" : "Installing OMP Orca");
  // Only an automatic first install may retry after an interruption.
  // A manual install can also be the first call that found OMP.
  const manual = !auto && !found;
  await storage.set(key, manual ? "removed" : { installing: release, previous: found?.receipt ?? null });
  try {
    await recheck(run, found);
  } catch (error) {
    if (!manual) await storage.set(key, saved);
    throw error;
  }

  try {
    await run("install", pkg + "@" + release);
  } catch (error) {
    if (signal?.aborted) throw error;
    // OMP may roll back by copying the old files to new inodes. Never
    // transfer ownership to another profile with the same manifest.
    const restored = await current(run).catch(() => undefined);
    if (signal?.aborted) throw error;
    if (!found && !manual && restored === null) await storage.set(key, saved);
    if (found && restored && restored !== "external" && restored.path === found.path &&
        restored.manifest === found.manifest && restored.receipt.version === found.receipt.version &&
        restored.enabled === found.enabled && restored.defaults === found.defaults) {
      await storage.set(key, restored.receipt);
    }
    throw error;
  }

  const installed = await current(run);
  signal?.throwIfAborted();
  if (!installed || installed === "external" || installed.receipt.version !== release ||
      !installed.enabled || !installed.defaults) {
    // A definite mismatch is different from an interrupted read. Never claim
    // a later manual install just because it matches this old target version.
    await storage.set(key, installed ? "external" : "removed");
    throw Error("Could not verify the installed version");
  }
  // Once verification passes, committing the receipt completes the command.
  // A cancellation during this write cannot undo a successful install.
  await storage.set(key, installed.receipt);
  return found ? "OMP Orca updated" : "OMP Orca installed";
}

export function registerInstaller(orca: OrcaWorkerApi, run: Run) {
  let busy = false;
  let hide: ReturnType<typeof setTimeout>;
  function status(text = "", tone: "neutral" | "success" | "warning" = "neutral", tooltip = text) {
    return orca.host.call("statusBar.update", { id: "setup", text: text || "OMP Orca", visible: !!text, tone, tooltip: tooltip || "OMP Orca" })
      .catch(() => orca.log("Could not update the OMP Orca status item."));
  }

  async function perform(action: Action, signal?: AbortSignal) {
    if (busy) return "OMP Orca setup is already running";
    busy = true;
    clearTimeout(hide);
    try {
      // The status bar always invokes Install. Report removal through the
      // command result only, including when a previous setup retry is visible.
      if (action === "uninstall") {
        await status();
        return await reconcile(orca.storage, action, run, version, () => {}, signal);
      }
      // Only background activation can wait for a tag's npm publish job.
      const waits = action === "auto" ? [5_000, 20_000, 60_000] : [];
      for (;;) {
        try {
          const result = await reconcile(orca.storage, action, run, version, text => void status(text), signal);
          if (result) {
            await status(result, "success");
            hide = setTimeout(() => void status(), 5_000);
          } else await status();
          return result;
        } catch (error) {
          const stderr = (error as { stderr?: string }).stderr ?? "";
          if (!waits.length || !/no version matching|\b404\b/i.test(stderr)) throw error;
          await status("Waiting for OMP Orca " + version);
          await delay(waits.shift()!);
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        await status();
        return "OMP Orca setup interrupted. Check omp plugin list before retrying.";
      }
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      // Subprocess output may include user paths or private registry settings.
      if (action === "uninstall") {
        const tip = (missing ? "Install omp on your PATH" : "Check OMP") +
          ", then run OMP Orca: Uninstall managed extension from the command palette.";
        orca.log("OMP Orca removal failed. " + tip);
        return tip;
      }
      const text = missing ? "OMP not found" : "OMP Orca · Retry";
      const tip = missing ? "Install omp on your PATH, then click to retry." :
        "Check OMP and access to npm, then click to retry.";
      orca.log(text + ". " + tip);
      await status(text, "warning", tip);
      return tip;
    } finally {
      busy = false;
    }
  }

  for (const action of ["install", "update", "uninstall"] as const) {
    orca.commands.register(action, (_, context) => {
      // Orca ends an invocation after 30 s. Budget the whole command,
      // including discovery, rechecks and verification, with time to report.
      const deadline = AbortSignal.timeout(25_000);
      return perform(action, context?.signal ? AbortSignal.any([context.signal, deadline]) : deadline);
    });
  }
  return perform("auto");
}

export default function activate(orca: OrcaWorkerApi) {
  // Activation has a deadline. Network I/O must not delay command registration.
  void registerInstaller(orca, omp);
}
