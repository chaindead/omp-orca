export const guide = "To delegate in Orca, read orca://projects then write directly to a listed URL. Mail arrives automatically.";

export const reference = [
  "Read orca://projects for launch options, then write JSON with a task directly to a listed /workers URL.",
  "Use read orca://workers or the returned worker URL for status. Write a clarification to its /message URL.",
  "Orca delivers mail automatically. Read orca://inbox for history. Write to a message's reply URL to answer it.",
].join("\n");

export const assignHelp = [
  "Use native write at the exact listed /workers URL. The eval wrapper loses the receipt. One write starts one OMP.",
  'Existing checkout (default): {"task":"..."}. The URL already selects the branch. Omit worktree, baseBranch and setup. Put any instructions for a later helper inside task.',
  'Fresh child under your workspace: {"task":"...","worktree":"new-child"}. The URL selects the repo. Always use the literal "new-child" for worktree.',
  'Example with a requested name, base and no setup: {"task":"...","worktree":"new-child","name":"review","baseBranch":"main","setup":"skip"}. Omit unrequested options for Orca defaults.',
  'Child workspace options also include displayName and comment. For setup use "skip" when forbidden, "inherit" for project policy, "run" only with explicit permission. Orca may rename a branch. Ask the worker for its current branch if needed.',
  "Either mode: taskTitle (task only), model, effort (requires model), timeoutMs (readiness). Omit unspecified fields. Share only the worker's task, constraints and required evidence.",
  "Omit keepOpen unless asked to retain the session. New worktrees normally stay open. Questions do not require it.",
  "Do not replace a worker or retry an uncertain start without explicit approval.",
  "After dispatching the requested assignments, end your turn. Mail arrives automatically. Do not poll. Read orca://inbox for history.",
  "Read the returned worker URL for status. Write plain text to its /message URL for a clarification or to a question's reply URL for the answer.",
].join("\n");

export const workerGuide = [
  "You have an active Orca assignment. Follow the task and local instructions. Read orca://me for status.",
  "Use native read/write with orca:// for Orca operations. The plugin handles the CLI and notifications.",
  "Only when explicitly asked to delegate, read orca://projects first and write directly to its listed URLs. Wait for helpers to settle and report failures.",
  "Write plain text to orca://me/ask for a decision or orca://me/blocked for a blocker. Then end your turn and wait for a reply.",
  "A handoff may clarify your task while a question is open. Use the answer when it arrives. For Orca actions, use only the URLs provided by Orca.",
  "Use orca://me/progress for optional passive notes. Mail arrives automatically. Do not poll or use local question dialogs.",
  "Submit worker_done once by writing JSON to orca://me/done with fields outcome, subject and body.",
  "Use outcome succeeded for completed work even if you found defects, failed only if you could not finish.",
  "Give a short subject. Describe what you did, found and left open in body. Stop after confirmation.",
].join("\n");
