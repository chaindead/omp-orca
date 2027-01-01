import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../plugin/orca-plugin.json";
import { reconcile, registerInstaller } from "../plugin/worker";
import metadata from "../package.json";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "omp-orca-installer-"));
  dirs.push(root);
  const pkg = "omp-orca";
  const path = join(root, "node_modules", pkg);
  const calls: string[] = [];
  type Stored = Awaited<ReturnType<Parameters<typeof reconcile>[0]["get"]>>;
  let receipt: Stored = null;
  const storage = {
    async get() { return receipt; },
    async set(_key: string, value: Stored) { receipt = value; },
  };
  const entry = {
    name: pkg, version: "0.0.1", enabled: true, path, enabledFeatures: null as string[] | null,
  };
  const list = { npm: [] as typeof entry[], marketplace: [] as { id: string }[] };
  const json = (file: string, data: unknown) => writeFileSync(join(root, file), JSON.stringify(data));
  function pin(spec: string) {
    json("package.json", { dependencies: { [pkg]: spec } });
  }
  function add(version: string) {
    mkdirSync(path, { recursive: true });
    entry.version = version;
    writeFileSync(join(path, "package.json"), JSON.stringify({ name: pkg, version }));
    pin(version);
    json("omp-plugins.lock.json", { plugins: { [pkg]: { version, enabledFeatures: null, enabled: true } } });
    list.npm = [entry];
  }
  function remove() {
    rmSync(path, { recursive: true, force: true });
    json("package.json", {});
    json("omp-plugins.lock.json", { plugins: {} });
    list.npm = [];
  }
  async function run(action: string, target?: string) {
    calls.push([action, target].filter(Boolean).join(" "));
    if (action === "doctor") {
      return JSON.stringify([{ name: "plugins_directory", status: "ok", message: "Found at " + root }]);
    }
    if (action === "install") add(target!.split("@")[1]);
    if (action === "uninstall") remove();
    return JSON.stringify(list);
  }
  const apply = (action: Parameters<typeof reconcile>[1] = "auto", version = "0.0.2", cli = run, progress = (_: string) => {}) =>
    reconcile(storage, action, cli, version, progress);
  const mutations = () => calls.filter(c => c !== "list" && c !== "doctor");
  return { calls, add, remove, pin, json, apply, entry, list, root, run, storage, mutations };
}

test("Orca publishes the same stable version as the extension", () => {
  expect(manifest.version).toBe(metadata.version);
  expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
});

test("first activation installs and verifies the pinned release once, then skips idle restarts", async () => {
  const f = fixture();
  await f.apply();
  const first = f.calls.length;
  await f.apply();
  await f.apply("auto", "0.0.1");
  expect(f.calls.length).toBe(first);
  expect(f.mutations()).toEqual(["install omp-orca@0.0.2"]);
  await f.apply("auto", "0.0.10");
  await f.apply("auto", "0.0.10");
  expect(f.mutations()).toEqual(["install omp-orca@0.0.2", "install omp-orca@0.0.10"]);
  await f.apply("update", "0.1.0");
  expect(f.entry.version).toBe("0.1.0");
});

test("manual and marketplace installations stay outside Orca management", async () => {
  for (const origin of ["user", "marketplace"]) {
    const f = fixture();
    if (origin === "user") f.add("0.0.1");
    else f.list.marketplace.push({ id: "omp-orca@demo" });
    await f.apply();
    await f.apply("auto", "0.0.3");
    await f.apply("install");
    await f.apply("update");
    await f.apply("uninstall");
    expect(f.mutations()).toEqual([]);
  }
});

test("updates leave disabled plugins and custom feature selections untouched", async () => {
  const f = fixture();
  await f.apply();
  f.entry.enabled = false;
  await f.apply("auto", "0.0.3");
  f.entry.enabled = true;
  f.entry.enabledFeatures = [];
  await f.apply("auto", "0.0.3");
  expect(f.mutations()).toEqual(["install omp-orca@0.0.2"]);
});

test("a replacement or linked checkout with the same version is no longer owned", async () => {
  for (const kind of ["file", "link"]) {
    const f = fixture();
    await f.apply();
    const backup = join(f.root, "backup");
    renameSync(f.entry.path, backup);
    if (kind === "link") symlinkSync(backup, f.entry.path, "dir");
    else f.add("0.0.2");
    await f.apply("auto", "0.0.3");
    await f.apply("uninstall");
    expect(f.mutations()).toEqual(["install omp-orca@0.0.2"]);
  }
});

test("a failed upgrade can retry after OMP restores the previous files from backup", async () => {
  const f = fixture();
  await f.apply();
  await expect(f.apply("auto", "0.0.3", async action => {
    if (action === "install") {
      renameSync(f.entry.path, join(f.root, "backup"));
      f.add("0.0.2");
      throw Error("No version matching");
    }
    return f.run(action);
  })).rejects.toThrow("No version matching");
  await f.apply("auto", "0.0.3");
  expect(f.mutations().at(-1)).toBe("install omp-orca@0.0.3");
  expect(f.entry.version).toBe("0.0.3");
});

test("a failed upgrade cannot transfer ownership to a different OMP profile", async () => {
  const f = fixture(), other = fixture();
  await f.apply();
  other.add("0.0.2");
  let switched = false;
  await expect(f.apply("auto", "0.0.3", async (action, target) => {
    if (action === "install") {
      switched = true;
      throw Error("interrupted");
    }
    return (switched ? other.run : f.run)(action, target);
  })).rejects.toThrow("interrupted");
  await f.apply("uninstall", "0.0.3", other.run);
  expect(await f.storage.get()).toBe("external");
  expect(other.mutations()).toEqual([]);
});

test("after either manual or managed removal only an explicit install restores the extension", async () => {
  for (const origin of ["user", "orca"]) {
    const f = fixture();
    await f.apply();
    if (origin === "user") f.remove();
    else {
      await f.apply("uninstall");
      expect(f.mutations().at(-1)).toBe("uninstall omp-orca");
    }
    await f.apply("auto", "0.0.3");
    await f.apply("auto", "0.0.4");
    expect(f.list.npm).toEqual([]);
    await f.apply("install", "0.0.4");
    expect(f.list.npm[0].version).toBe("0.0.4");
  }
});

test("failed discovery, failed installs and unverified versions never claim ownership", async () => {
  const f = fixture();
  await expect(f.apply("auto", "0.0.2", async () => "{}")).rejects.toThrow("Unexpected OMP");
  await expect(f.apply("auto", "0.0.2", async action => {
    if (action === "install") throw Error("offline");
    return f.run(action);
  })).rejects.toThrow("offline");
  await expect(f.apply("auto", "0.0.2", async action => {
    if (action === "install") return f.run(action, "omp-orca@0.0.1");
    return f.run(action);
  })).rejects.toThrow("verify");
  expect(await f.storage.get()).toBe("external");
  f.add("0.0.2");
  await f.apply("uninstall");
  expect(f.list.npm[0].version).toBe("0.0.2");
});

test("a manual install or upgrade at the same version changes the source, not the files", async () => {
  for (const action of ["auto", "install", "update", "uninstall"] as const) {
    const f = fixture();
    await f.apply();
    f.pin("^0.0.2");
    await f.apply(action, "0.0.3");
    expect(await f.storage.get()).toBe("external");
    expect(f.mutations()).toEqual(["install omp-orca@0.0.2"]);
  }
});

test("incomplete user installations are protected even when OMP list is empty", async () => {
  for (const kind of ["pin", "disabled", "settings", "marketplace", "dangling link", "orphan directory"]) {
    const f = fixture();
    if (kind === "pin") f.pin("0.0.1");
    if (kind === "disabled") f.json("omp-plugins.lock.json", { plugins: { "omp-orca": { enabled: false } } });
    if (kind === "settings") f.json("omp-plugins.lock.json", { settings: { "omp-orca": {} } });
    if (kind === "marketplace") f.json("installed_plugins.json", { plugins: { "omp-orca@demo": [{}] } });
    if (kind === "orphan directory") mkdirSync(f.entry.path, { recursive: true });
    if (kind === "dangling link") {
      mkdirSync(join(f.root, "node_modules"));
      symlinkSync(join(f.root, "missing"), f.entry.path, "dir");
    }
    await f.apply();
    await f.apply("install");
    expect(await f.storage.get()).toBe("external");
    expect(f.mutations()).toEqual([]);
  }
});

test("unknown profiles and corrupt metadata never authorize an install", async () => {
  const f = fixture();
  await expect(f.apply("auto", "0.0.2", action => action === "doctor" ? Promise.resolve("[]") : f.run(action)))
    .rejects.toThrow("Unknown OMP plugins directory");
  writeFileSync(join(f.root, "package.json"), "{");
  await expect(f.apply()).rejects.toThrow();
  expect(f.mutations()).toEqual([]);
});

test("an interrupted install or upgrade without a confirmed receipt leaves the new files unmanaged", async () => {
  for (const existing of [false, true]) {
    for (const failure of ["cli", "list", "receipt"]) {
      const f = fixture();
      if (existing) await f.apply("auto", "0.0.1");
      let written = false;
      const save = f.storage.set;
      f.storage.set = async (key, value) => {
        if (written && failure === "receipt") throw Error("interrupted");
        return save(key, value);
      };
      await expect(f.apply("auto", "0.0.2", async (action, target) => {
        if (written && failure === "list") throw Error("interrupted");
        const result = await f.run(action, target);
        if (action === "install") {
          written = true;
          if (failure === "cli") throw Error("interrupted");
        }
        return result;
      })).rejects.toThrow("interrupted");
      expect(await f.storage.get()).toMatchObject({ installing: "0.0.2" });
      f.storage.set = save;
      if (existing) await f.apply();
      await f.apply("auto", "0.0.3");
      await f.apply("uninstall", "0.0.3");
      expect(await f.storage.get()).toBe("external");
      expect(f.list.npm[0].version).toBe("0.0.2");
      expect(f.mutations().at(-1)).toBe("install omp-orca@0.0.2");
    }
  }
});

test("pending setup cannot claim a manual copy even with the exact target pin", async () => {
  for (const existing of [false, true]) {
    for (const pin of ["0.0.3", "^0.0.3"]) {
      for (const action of ["auto", "install", "update", "uninstall"] as const) {
        const f = fixture();
        if (existing) await f.apply();
        await f.storage.set("extension", { installing: "0.0.3", previous: await f.storage.get() });
        f.add("0.0.3");
        f.pin(pin);
        f.calls.length = 0;
        await f.apply(action, "0.0.3");
        await f.apply("auto", "0.0.4");
        await f.apply("uninstall", "0.0.4");
        expect(await f.storage.get()).toBe("external");
        expect(f.mutations()).toEqual([]);
      }
    }
  }
});

test("an interrupted first install retries once on the same or a newer release", async () => {
  for (const release of ["0.0.2", "0.0.3"]) {
    const f = fixture();
    const save = f.storage.set;
    f.storage.set = async (key, value) => {
      await save(key, value);
      throw Error("interrupted");
    };
    await expect(f.apply()).rejects.toThrow("interrupted");
    expect(await f.storage.get()).toEqual({ installing: "0.0.2", previous: null });
    f.storage.set = save;
    await f.apply("auto", release);
    await f.apply("auto", release);
    expect(f.mutations()).toEqual(["install omp-orca@" + release]);
    expect(await f.storage.get()).toMatchObject({ version: release });
  }
});

test("an interrupted upgrade resumes only for the previous confirmed copy", async () => {
  for (const removed of [false, true]) {
    const f = fixture();
    await f.apply();
    await f.storage.set("extension", { installing: "0.0.3", previous: await f.storage.get() });
    if (removed) f.remove();
    f.calls.length = 0;
    await f.apply("auto", "0.0.4");
    if (removed) expect(await f.storage.get()).toBe("removed");
    else expect(await f.storage.get()).toMatchObject({ version: "0.0.4" });
    expect(f.mutations()).toEqual(removed ? [] : ["install omp-orca@0.0.4"]);
  }
});

async function register(f: ReturnType<typeof fixture>, run: Parameters<typeof registerInstaller>[1]) {
  type Command = (args: unknown, context: { signal: AbortSignal }) => Promise<string | undefined>;
  const commands = new Map<string, Command>();
  const visible = new Set<string>();
  const host = {
    storage: f.storage,
    log() {},
    commands: { register(id: string, handler: Command) { commands.set(id, handler); } },
    host: { async call(_method: string, item: { id: string; visible: boolean }) {
      if (item.visible) visible.add(item.id);
      else visible.delete(item.id);
    } },
  };
  await registerInstaller(host as unknown as Parameters<typeof registerInstaller>[0], run);
  const items = manifest.contributes.statusBarItems;
  const actions = () => items.filter(item => visible.has(item.id)).map(item => item.command);
  const invoke = (action: string, signal = new AbortController().signal) => commands.get(action)!(undefined, { signal });
  return { actions, invoke };
}

test("cancellation before or during a final recheck prevents installation, update and removal", async () => {
  for (const action of ["install", "update", "uninstall"]) {
    const f = fixture();
    const cancel = new AbortController();
    let lists = 0;
    await f.storage.set("extension", "removed");
    const { invoke, actions } = await register(f, async (op, target) => {
      if (op === "list" && ++lists === 2) cancel.abort();
      return f.run(op, target);
    });
    if (action !== "install") await f.apply("install", "0.0.1");
    const saved = await f.storage.get();
    f.calls.length = 0;
    expect(await invoke(action, AbortSignal.abort())).toContain("interrupted");
    expect(f.calls).toEqual([]);
    expect(await invoke(action, cancel.signal)).toContain("interrupted");
    expect(lists).toBe(2);
    expect(f.calls.at(-1)).toBe("list");
    expect(f.mutations()).toEqual([]);
    expect(await f.storage.get()).toEqual(saved);
    expect(actions()).toEqual([]);
  }
});

test("the command deadline cancels the running CLI and a restart respects a previous removal", async () => {
  const f = fixture();
  await f.storage.set("extension", "removed");
  const deadline = new AbortController();
  let running: AbortSignal | undefined;
  const { invoke } = await register(f, async (op, target, signal) => {
    if (op !== "install") return f.run(op, target);
    running = signal;
    deadline.abort();
    throw Object.assign(Error("interrupted"), { stderr: "404" });
  });
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  try {
    expect(await invoke("install")).toContain("interrupted");
    expect(running?.aborted).toBe(true);
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout.mock.calls[0][0]).toBeLessThan(30_000);
  } finally {
    timeout.mockRestore();
  }
  expect(f.calls).toEqual(["list", "doctor", "list", "doctor"]);
  expect(await f.storage.get()).toBe("removed");
  await f.apply();
  expect(f.mutations()).toEqual([]);
});

test("an aborted command never takes ownership of files left by the CLI or a manual install", async () => {
  for (const stage of ["install", "verification"]) {
    const f = fixture();
    await f.storage.set("extension", "removed");
    const cancel = new AbortController();
    const { invoke, actions } = await register(f, async (op, target) => {
      const result = await f.run(op, target);
      if ((op === "install" && stage === "install") || (op === "list" && f.list.npm.length)) cancel.abort();
      return result;
    });
    expect(await invoke("install", cancel.signal)).toContain("interrupted");
    expect(f.calls.at(-1)).toBe(stage === "install" ? "install omp-orca@" + manifest.version : "list");
    expect(actions()).toEqual([]);
    expect(await invoke("uninstall")).toContain("Managed outside Orca");
    expect(f.mutations()).toEqual(["install omp-orca@" + manifest.version]);
  }
});

test.each(["removed", "undiscovered"])("cancelling verification never reinstalls a deleted copy (%s)", async state => {
  const f = fixture();
  if (state === "removed") await f.storage.set("extension", "removed");
  const cancel = new AbortController();
  let starting = true;
  const { invoke } = await register(f, async (op, target) => {
    if (starting) throw Object.assign(Error("OMP missing at activation"), { code: "ENOENT" });
    if (op === "list" && f.list.npm.length) {
      f.remove();
      cancel.abort();
    }
    return f.run(op, target);
  });
  starting = false;
  expect(await invoke("install", cancel.signal)).toContain("interrupted");
  await f.apply("auto", manifest.version);
  expect(await f.storage.get()).toBe("removed");
  expect(f.mutations()).toEqual(["install omp-orca@" + manifest.version]);
});

test("a verified install stays successful if cancellation arrives while saving its receipt", async () => {
  const f = fixture();
  await f.storage.set("extension", "removed");
  const cancel = new AbortController();
  const save = f.storage.set;
  f.storage.set = async (key, value) => {
    if (value && typeof value === "object" && "stamp" in value) cancel.abort();
    await save(key, value);
  };
  const { invoke } = await register(f, f.run);
  expect(await invoke("install", cancel.signal)).toBe("OMP Orca installed");
  expect(cancel.signal.aborted).toBe(true);
  expect(await f.storage.get()).toMatchObject({ version: manifest.version });
  expect(await invoke("uninstall")).toBe("OMP Orca removed");
});

test("removal errors never expose an Install shortcut, including when OMP is missing", async () => {
  const f = fixture();
  let failure = "list";
  const { invoke, actions } = await register(f, async (action, target) => {
    if (action !== failure) return f.run(action, target);
    throw Object.assign(Error("CLI failed"), { code: action === "list" ? "ENOENT" : "EACCES" });
  });
  await f.apply("auto", manifest.version);
  for (const stage of ["list", "uninstall"]) {
    expect(actions()).toEqual(["install"]);
    failure = stage;
    const tip = await invoke("uninstall");
    expect(tip).toContain("Uninstall managed extension");
    expect(tip).not.toContain("click");
    expect(actions()).toEqual([]);
    expect(f.list.npm).toHaveLength(1);
    if (stage === "list") await invoke("install");
  }
  failure = "";
  expect(await invoke("uninstall")).toBe("OMP Orca removed");
  expect(actions()).toEqual([]);
  expect(f.mutations()).toEqual(["install omp-orca@" + manifest.version, "uninstall omp-orca"]);
});

test("a concurrent manual install wins before first install, upgrade or removal", async () => {
  for (const op of ["initial", "upgrade", "uninstall"]) {
    const f = fixture();
    if (op !== "initial") await f.apply();
    f.calls.length = 0;
    await expect(f.apply(op === "uninstall" ? "uninstall" : "auto", "0.0.3", f.run, () => f.add("0.0.5")))
      .rejects.toThrow("changed");
    await f.apply("auto", "0.0.3");
    expect(f.entry.version).toBe("0.0.5");
    expect(f.mutations()).toEqual([]);
    expect(await f.storage.get()).toBe("external");
  }
});

test("last-minute disabling or re-pinning aborts the update without touching OMP", async () => {
  for (const change of ["disable", "repin"]) {
    const f = fixture();
    await f.apply();
    await expect(f.apply("auto", "0.0.3", f.run, () => {
      if (change === "disable") f.entry.enabled = false;
      else f.pin("^0.0.2");
    })).rejects.toThrow("changed");
    expect(f.mutations()).toEqual(["install omp-orca@0.0.2"]);
  }
});
