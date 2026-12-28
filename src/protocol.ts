import type { AgentSession } from "@oh-my-pi/pi-coding-agent";
import { escapeHarnessTags } from "@oh-my-pi/pi-coding-agent/session/harness-tags";
import {
  InternalUrlRouter, type InternalUrl, type ProtocolHandler, type WriteContext,
} from "@oh-my-pi/pi-coding-agent/internal-urls";
import { guide, reference } from "./guide";
import { encode, visible } from "./view";

type Owner = {
  read(path: string, signal?: AbortSignal): Promise<unknown>;
  write(path: string, content: string, signal?: AbortSignal): Promise<unknown>;
  check(): void;
};
const attach = Symbol.for("omp-orca/attach-v1");
type Protocol = ProtocolHandler & {
  [attach](host: AgentSession, owner: Owner): () => void;
};

function create(): Protocol {
  const owners = new Map<AgentSession, Owner>();
  const router = InternalUrlRouter.instance();
  function lookup(url: InternalUrl, ctx?: WriteContext) {
    ctx?.signal?.throwIfAborted();
    const host = ctx?.session?.getAgentSession?.() as AgentSession | undefined;
    const owner = host && owners.get(host);
    if (!host || !owner || ctx?.cwd !== host.sessionManager.getCwd()) throw Error("No matching Orca session.");
    owner.check();
    const path = url.rawHref ?? url.href;
    if (!/^orca:\/\/[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.split("/").some(part => part === "." || part === "..")) {
      throw Error("Invalid Orca URL.");
    }
    return { owner, path, host };
  }
  const protocol: Protocol = {
    scheme: "orca",
    spec: {
      backing: "device", selectors: "lines", immutable: true,
      write: { via: "handler", scope: "workspace", payload: "verbatim",
        tier: url => url.rawHost === "projects" ? "exec" : "write" },
    },
    promptDoc: () => guide,
    promptReference: () => reference,
    [attach](host, owner) {
      if (owners.has(host)) throw Error("Duplicate omp-orca extension in this session.");
      owners.set(host, owner);
      return () => {
        if (owners.get(host) === owner) owners.delete(host);
        if (!owners.size && router.getHandler("orca") === protocol) router.unregister("orca");
      };
    },
    async resolve(url, ctx) {
      const { owner, path } = lookup(url, ctx);
      const data = await owner.read(path, ctx?.signal);
      owner.check();
      if (typeof data === "string") return { url: path, content: escapeHarnessTags(visible(data)), contentType: "text/markdown" };
      return { url: path, content: encode(data), contentType: "application/json" };
    },
    async write(url, content, ctx) {
      const { owner, path, host } = lookup(url, ctx);
      if (host.getPlanModeState?.()?.enabled) throw Error("Orca writes are unavailable in plan mode.");
      const result = await owner.write(path, content, ctx?.signal);
      owner.check();
      return { content: [{ type: "text", text: encode(result) }] };
    },
  };
  return protocol;
}

// OMP shares this router between sessions, even when extension modules load twice.
export function register() {
  const router = InternalUrlRouter.instance();
  const existing = router.getHandler("orca") as Protocol | undefined;
  if (existing) {
    if (!existing[attach]) throw Error("Another extension already handles orca://.");
    return existing;
  }
  const protocol = create();
  router.register(protocol);
  return protocol;
}

export function connect(host: AgentSession, owner: Owner) {
  const protocol = register();
  const detach = protocol[attach](host, owner);
  return { detach, active: () => InternalUrlRouter.instance().getHandler("orca") === protocol };
}
