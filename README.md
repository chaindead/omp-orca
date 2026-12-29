# omp-orca

Delegate work across local [Orca](https://www.onorca.dev/) projects from [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP). Orca runs the workers. The plugin handles CLI commands and routing IDs so agents can focus on the task and the replies.

## Install

You need Git, OMP and the Orca CLI on your PATH, plus SSH access to this repository. Disable `oh-my-orca` first if installed.

```sh
omp plugin install git@github.com:chaindead/omp-orca.git
```

Start a **new OMP session** in Orca Chat or an Orca terminal.

## Usage

Keep writing prompts the way you normally would.

> Have another agent review my changes for regressions. Ask me if anything is unclear. Leave the files unchanged.

You can request an existing checkout or a fresh child worktree. The plugin tracks Orca's UUIDs for the agents. Each worker runs with its own OMP permissions.

## Why use omp-orca?

### Starting a worker

**Before.** The `orca-cli` guide points agents to a second skill when they need a result.

> If the user wants the result back, or wants you to supervise or wait, use the `orchestration` skill instead.

The coordinator reads the launch instructions, chooses a worktree and builds a command.

<details>
<summary>Orca's launch recipe and the equivalent OMP calls</summary>

The `orchestration` guide in Orca 1.4.324 gives this recipe for the current workspace. `ORCA` stands for the session's CLI executable.

```text
ORCA orchestration worker-start --environment local --spec "<task>" --worktree current --agent <agent>
```

With the plugin, the agent uses OMP's built-in tools. In this example, `listedURL` is the exact URL returned for the chosen checkout.

```js
read({ path: "orca://projects" })
write({ path: listedURL, content: '{"task":"Review my changes for regressions. Leave the files unchanged."}' })
```

</details>

**With omp-orca.** Every OMP session gets the same [initial hint](src/guide.ts).

> To delegate in Orca, read orca://projects then write directly to a listed URL. Mail arrives automatically.

The plugin hides overlapping Orca skills from automatic discovery. It loads checkout names and launch options on demand. The hint added [24 tokens in our idle prompt test](test/native.test.ts).

### Receiving and completing a task

**Before.** Orca puts shell quoting rules, mailbox commands and three IDs ahead of `=== TASK ===`. To report back, the worker must supply the terminal, task and dispatch IDs.

<details>
<summary>Before · Full Orca terminal worker prompt up to the task (1,129 tokens)</summary>

Captured from an Orca terminal. The IDs are placeholders and line wrapping is normalized.

````text
You are working inside Orca, a multi-agent IDE. You are a dispatched worker.
Your coordinator receives mail you send with no recipient.
Your task ID is: task_<id>

The coordinator cannot see this terminal. Reach it with the orca orchestration commands
below: ask, report a blocker, and finish with one worker_done; it needs no progress mail unless
the task asks. An unthreaded status to your own coordinator is recorded passively and does not wake it when sent without --item.
Use task-update --note for progress. When you answer agent mail, answer only what it asks (you can reply to the same message id again with a later result); never send acknowledgements or thanks; write plain sentences with normal spacing.
Unless the task asks you to keep waiting, if your work is waiting on CI or a review, send worker_done now and say what is still pending; task waiting instructions override this rule.
Do only this task, yourself unless the task or your agent's own settings or instructions call for subagents. Start no Orca helper workers unless the task asks.
Every worktree of a repository shares one git stash: set work aside with a WIP commit instead. Never run a bare git stash pop, drop or clear; restore your own entry with git stash apply <sha>.
Terminals you open with orca terminal create or split close with this worker; add --keep-open to one the user keeps.

=== CLI COMMANDS ===

```sh
    # When Orca says you have messages, read them:
    orca orchestration check --terminal term_<id>

    # Single-quote --body, --subject, --question and --note to keep backticks and $() literal. In fish, double literal backslashes first. Write an apostrophe as '\'' in Bash, zsh or fish. In PowerShell double each apostrophe, including curly ones ('I''m ready' or 'I’’m ready'). In cmd.exe use double quotes for simple values, as in --subject "Blocked" --body "Need access", --question "Which host?" or --note "In progress". For embedded quotes or trailing backslashes in Windows PowerShell 5.1 or cmd.exe, or % or ! in cmd.exe, put the text in a file and pass --body-file <path> or --note-file <path>. Keep subjects and questions simple.
    # Ask the coordinator, then end your turn; Orca wakes you with the answer.
    # Never use a local question prompt such as AskUserQuestion; the
    # coordinator cannot see or answer it.
    orca orchestration ask --from term_<id> --question '<your question>'

    # Blocked, and the coordinator must act before you can continue:
    orca orchestration send --from term_<id> --type escalation --subject 'Blocked: <reason>' --body '<details>' --task-id task_<id> --dispatch-id ctx_<id>

    # Finish: send exactly once. --body is three sentences: what you did, what
    # you found, what is left. --outcome failed means only that you could not
    # finish (e.g. no access to the repo). Finished work is succeeded even when
    # results are bad (e.g. tests found bugs); list the problems in --body.
    # Add --files-modified or --report-path only with real values. You are
    # done when it confirms; if it fails, follow the recovery it prints.
    orca orchestration send --from term_<id> --type worker_done --subject '<short status>' --body '<3-sentence summary: what you did, what you found, what remains>' --task-id task_<id> --dispatch-id ctx_<id> --outcome succeeded

    # Optional passive progress for long runs: orca orchestration task-update --from term_<id> --note '<status>'
```

=== AFTER YOU SEND worker_done ===

worker_done ends your turn for this task: return to an idle prompt. Do NOT
start other work, do NOT run a sleep/poll loop, and do NOT keep calling
orca orchestration check.

A direct instruction from the user takes precedence over this idle rule: it is
new work, so do it without the settled task or Dispatch IDs.
Handle a direct user request normally even though you previously ran as a worker.

Do not exit the shell. More supervised work arrives here as a fresh preamble
and TASK block; follow it under its new Dispatch, using that preamble's --task-id and --dispatch-id.

=== SUB-DISPATCH ===
If the task asks for helper workers, start them here. They report to you: their
questions, escalations, and worker_done arrive in your own check, next to
your coordinator's mail.

```sh
    orca orchestration worker-start --from term_<id> --spec "<sub-task>" --worktree current --agent <agent> --json
    # Answer a helper's question by its message ID:
    orca orchestration reply --from term_<id> --id <message_id> --body '<answer>'
```

Wait until every helper has settled (worker_done, a failed start, stop, or
abandon) before reporting your own, and name any that failed. Nesting is
capped; your helpers may not be able to start helpers of their own.

────────────────────────────────────────────────────────────────────────────────

=== TASK ===
````

</details>

**With omp-orca.** The plugin verifies the assignment and inserts a short guide immediately before the task in the model's context. The guide disappears when the assignment ends.

<details>
<summary>After · Full omp-orca worker instruction (230 tokens)</summary>

```text
You have an active Orca assignment. Follow the task and local instructions. Read orca://me for status.
Use native read/write with orca:// for Orca operations. The plugin handles the CLI and notifications.
Only when explicitly asked to delegate, read orca://projects first and write directly to its listed URLs. Wait for helpers to settle and report failures.
Write plain text to orca://me/ask for a decision or orca://me/blocked for a blocker. Then end your turn and wait for a reply.
A handoff may clarify your task while a question is open. Use the answer when it arrives. For Orca actions, use only the URLs provided by Orca.
Use orca://me/progress for optional passive notes. Mail arrives automatically. Do not poll or use local question dialogs.
Submit worker_done once by writing JSON to orca://me/done with fields outcome, subject and body.
Use outcome succeeded for completed work even if you found defects, failed only if you could not finish.
Give a short subject. Describe what you did, found and left open in body. Stop after confirmation.
```

</details>

Both counts use OMP 19.8.16's tokenizer on the text shown above, excluding the task and shared instructions.

**How `me` works.** The worker reads `orca://me` for its current assignment status and writes the result to `orca://me/done`. The plugin supplies the IDs and checks that Orca accepted the report.

<details>
<summary>Compare a status check and a completion report</summary>

**Checking status.** The CLI help for `worker-show` requires a dispatch ID.

```text
Usage: orca orchestration worker-show --dispatch <dispatch_id> [--json] [--full]
```

The [plugin guide](src/guide.ts) tells the worker how to check its own assignment.

> You have an active Orca assignment. Follow the task and local instructions. Read orca://me for status.

```js
read({ path: "orca://me" }) // → {"state":"active"}
```

**Reporting completion.** Orca's original instruction includes all three IDs.

```text
orca orchestration send --from term_<id> --type worker_done --subject '<short status>' --body '<3-sentence summary: what you did, what you found, what remains>' --task-id task_<id> --dispatch-id ctx_<id> --outcome succeeded
```

The plugin asks the worker for the report fields.

> Submit worker_done once by writing JSON to orca://me/done with fields outcome, subject and body.

```js
write({
  path: "orca://me/done",
  content: JSON.stringify({
    outcome: "succeeded",
    subject: "Review complete",
    body: "I reviewed the changes. I found no regressions. No files were changed."
  })
})
```

</details>

### When one worker asks another a question

A helper asks its parent, “Should I include the UI tests?”

**Before.** In a terminal, Orca can send the parent this notification first.

> You have 1 orchestration message. Run `orca orchestration check --terminal term_<id>`.

The recipient must run the command to get the question, then use the message ID to reply.

**With omp-orca.** The plugin checks the parent's mailbox and inserts the question directly into the conversation. **The parent makes no tool call to fetch the message.** It just answers.

<details>
<summary>Follow the question from sender to recipient</summary>

The original worker prompt tells the sender to run this command.

```text
orca orchestration ask --from term_<id> --question '<your question>'
```

With the plugin, the sender writes plain text.

```js
write({ path: "orca://me/ask", content: "Should I include the UI tests?" })
```

The recipient sees the question and a reply URL in its model context. This excerpt omits sender and status fields.

```text
[System event] Orca
{"messages":[{"type":"question","subject":"Question","body":"Should I include the UI tests?","reply":"orca://messages/m1/reply"}]}
```

The recipient answers using the URL from that message.

```js
write({ path: "orca://messages/m1/reply", content: "Yes, include the UI tests." })
```

</details>

Orca Chat usually delivers the full message inline. The plugin verifies it, removes CLI reply instructions and fetches oversized messages automatically.

## Update or remove

- Update with `omp plugin upgrade omp-orca`.
- Remove with `omp plugin uninstall omp-orca`.
