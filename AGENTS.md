# omp-orca

- Route `orca://` through OMP’s built-in `read` and `write` tools.
- Keep the idle prompt to one line. Load instructions on demand.
- Verify assignments and mail against the active session before exposing them to the model.
- Check Orca after a launch timeout. Retry only with explicit approval.
- Run `bun run test` after code changes. Keep tests offline.
