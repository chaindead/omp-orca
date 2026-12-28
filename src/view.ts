// Only Orca-provided text crosses this boundary. Never rewrite a normal
// user prompt, repository file or routing key used by the CLI.
const routes = /(?:orca_session_id:|structworker_|::workspace:)[\w-]+|\b(?:ctx|run|task|term|msg|req|wtr)_(?:[a-z]+_)*[0-9a-f]{8,}(?:-[0-9a-f]+)*\b/gi;

export function visible(text: string) {
  return text.replace(routes, "[internal]");
}

export function encode(value: unknown) {
  return visible(JSON.stringify(value)).replaceAll("<", "\\u003c");
}

// Orca diagnostics can contain a recovery command, worker output and IDs.
export function diagnostic(error: unknown, code?: unknown) {
  const reason = [code, error].filter(v => typeof v === "string").join(" ");
  if (/nesting|nested worker|depth/i.test(reason)) return "Orca refused this helper at the current nesting depth.";
  if (/busy|not idle/i.test(reason)) return "The Orca recipient is busy. Delivery is unconfirmed.";
  if (/recipient_unreachable|dispatch_inactive|worker_identity_changed|not confirmed running|no longer active|not running|unavailable/i.test(reason)) return "The Orca worker is unavailable.";
  if (/permission|unauthorized|forbidden/i.test(reason)) return "Orca denied this operation.";
  return "Orca could not confirm the operation. Check its state before retrying.";
}
