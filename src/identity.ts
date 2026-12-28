type Identity = { terminal: string; pane?: string; sessionId?: string };

// Orca injects a stable session ID into each Chat process. A worker also gets
// a distinct resource handle. Keep both, never the launch or tool tokens.
export function identity(env: Record<string, string | undefined> = process.env): Identity {
  const handle = env.ORCA_TERMINAL_HANDLE;
  if (env.ORCA_STRUCTURED_SESSION) {
    const sessionId = env.ORCA_AGENT_SESSION_ID?.trim();
    if (!sessionId || !/^[\w-]{8,128}$/.test(sessionId) || /^(term|structworker)_/.test(sessionId) ||
        (handle && !/^structworker_[\w-]+$/.test(handle))) return { terminal: "" };
    const pane = "orca_session_id:" + sessionId;
    return { terminal: handle || pane, pane, sessionId };
  }
  if (!handle || !/^term_[\w-]+$/.test(handle)) return { terminal: "" };
  return { terminal: handle, pane: env.ORCA_AGENT_PANE || env.ORCA_PANE_KEY };
}
