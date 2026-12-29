import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../plugin/orca-plugin.json";
import { reconcile } from "../plugin/worker";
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

test("interrupted install and upgrade recover on restart, including a skipped release", async () => {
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
      expect(await f.storage.get()).toMatchObject({ version: "0.0.3" });
      expect(f.mutations().slice(-2)).toEqual(["install omp-orca@0.0.2", "install omp-orca@0.0.3"]);
    }
  }
});

test("a manual replacement during recovery cannot be adopted or removed", async () => {
  const f = fixture();
  await f.apply();
  await f.storage.set("extension", { installing: "0.0.3", previous: await f.storage.get() });
  f.add("0.0.3");
  f.pin("^0.0.3");
  await f.apply("uninstall", "0.0.3");
  expect(await f.storage.get()).toBe("external");
  expect(f.mutations()).toEqual(["install omp-orca@0.0.2"]);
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
