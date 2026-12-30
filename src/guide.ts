export const guide = 'Orca workers can take tasks and report back across repos and branches. Options via read("orca://projects").';

export const reference = [
  "Read orca://projects for local workspaces and OMP worker options.",
  "Read orca://workers or a returned worker URL for status. Write plain text to an active worker's /message URL for a clarification.",
  "Read orca://inbox for history. Write plain text to a message's reply URL to answer it.",
].join("\n");

export const assignHelp = [
  "Workers report back. Handoff without a report is outside this interface. If your own worker is already active on this task, write plain text to its /message URL.",
  "Use native write at the exact listed /workers URL. Pass content as a JSON string. One call starts one local OMP worker. The eval wrapper loses the receipt.",
  "Start up to about four independent workers in parallel and the rest as results arrive. If the requested workspace, machine or agent is unavailable, report it without substituting another.",
  "Choose the URL by project first. A branch name in another project is never a match.",
  '- Existing workspace (default) {"task":"..."}. Use [current] for work here. Use another existing workspace when requested or continuing work there without an active worker of yours. Never use unrelated active workspaces. The URL selects the branch. Omit worktree, baseBranch and setup.',
  '- New Git worktree {"task":"...","worktree":"new-child"}. Use when requested or sharing would conflict. For a bot starting fresh, unrelated Git code work, this is the default.',
  "Each \"new-child\" write creates a separate workspace under yours in the URL's repo. baseBranch selects a base within that repo. Always use the literal \"new-child\" for worktree. Omit name, baseBranch and setup unless requested. Orca picks the name and uses the project's default base and setup policy.",
  'For a requested name, base and no setup, use {"task":"...","worktree":"new-child","name":"review","baseBranch":"main","setup":"skip"}. Orca may rename the branch. Child options include displayName and comment. For setup, "inherit" follows project policy and "run" requires explicit permission.',
  "Make task self-contained with the goal, permitted edits, constraints, deliverable and evidence. Optional taskTitle, model, effort (requires model) and timeoutMs (readiness). Omit unspecified fields.",
  'Set "keepOpen":true if the user wants to watch the chat or use it after the report. Otherwise omit keepOpen, even for questions. New worktrees normally stay open.',
].join("\n");

export const workerGuide = [
  "You have an active Orca assignment. Follow the task and local instructions. Use native read/write for orca://. Read orca://me for status.",
  "Only start Orca helpers if the task asks. Read orca://projects for options. Wait for all helpers to settle and name any that failed.",
  "Write plain text to orca://me/ask for a decision or orca://me/blocked when the coordinator must act. End your turn. A clarification may arrive before the answer. Never poll Orca or use local question dialogs.",
  "Optional passive progress notes go to orca://me/progress.",
  "Worktrees of one repo share git stash. Set work aside with a WIP commit. Never run bare git stash pop, drop or clear.",
  "If only CI or review is pending, submit done now and say what's pending unless instructed to wait.",
  "Write a JSON string once to orca://me/done with outcome, a short subject and a three-sentence body covering what you did, found and left open. Use succeeded for finished work even if checks found problems, failed only if unable to finish. Stop on confirmation. On error, follow the recovery instructions.",
].join("\n");

export const hints = {
  start: "After this batch of requested launches, end your turn. Orca delivers questions and reports automatically. Do not poll.",
  unknown: "Read the returned worker URL once to check this launch. If still uncertain, report it. Do not retry or replace the worker without explicit approval.",
  failed: "Report the failed start. Do not retry or replace the worker on your own.",
  sendFailure: "Do not resend on your own. Follow any recovery instructions in this response.",
  question: "Write plain text to the reply URL if the task or user already supplies the answer. Otherwise ask the user first.",
  helperQuestion: "Write plain text to the reply URL if the task or coordinator already supplies the answer. Otherwise ask your coordinator via orca://me/ask first.",
  settled: "Once all workers have settled, report each task's outcome, evidence and open blockers.",
} as const;
