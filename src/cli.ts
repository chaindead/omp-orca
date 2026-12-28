import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { isRecord, tryParseJson } from "@oh-my-pi/pi-utils";
import { diagnostic } from "./view";

// Each operation validates its own Orca response shape before use.
export type Call = (args: string[], timeoutMs?: number) => Promise<any>;

export class OrcaError extends Error {
  constructor(message: string, readonly requestId?: string, readonly retryAllowed = false, readonly refused = false) {
    super(message);
  }
}

// Never use a command, executable or sender copied from a terminal notification.
export function cli(api: ExtensionAPI, check: () => void, signal: AbortSignal): Call {
  const bin = process.env.ORCA_CLI_COMMAND ||
    (process.env.ORCA_DEV_REPO_ROOT ? "orca-dev" : process.platform === "linux" ? "orca-ide" : "orca");
  return async (args: string[], timeout = 15_000) => {
    check();
    signal.throwIfAborted();
    const res = await api.exec(bin, [...args, "--environment", "local", "--json"], { signal, timeout })
      .catch(() => { signal.throwIfAborted(); throw new OrcaError("Could not run the local Orca CLI. Check the installation."); });
    check();
    signal.throwIfAborted();
    const data = tryParseJson(res.stdout);
    if (!isRecord(data) || res.killed) {
      throw new OrcaError("Orca did not return a receipt. Check the operation before retrying.");
    }
    // A worker-start or wait can exit 1 and still supply a valid recovery receipt.
    if (data.ok === true && data.result != null && (res.code === 0 || res.code === 1)) return data.result;
    const err = isRecord(data.error) ? data.error : {};
    const details = isRecord(err.data) ? err.data : {};
    const key = details.orchestrationRequestId ?? details.requestId;
    const id = typeof key === "string" ? key : undefined;
    const recovery = isRecord(details.recovery) ? details.recovery : {};
    const command = recovery.retryCommand;
    const retry = !!id && Array.isArray(command) && command.at(-2) === "--retry-request" && command.at(-1) === id;
    // An unsent retry says nothing about the original operation.
    const unsent = details.requestSent === false || recovery.disposition === "not_sent";
    const refused = !args.includes("--retry-request") && (details.effectsApplied === false || unsent);
    throw new OrcaError(diagnostic(err.message, err.code), id, retry, refused);
  };
}
