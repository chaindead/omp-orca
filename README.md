# ![omp-orca — Orca and Oh My Pi shake hands](docs/omp-orca.svg)

<p align="center">
  <strong>Native <a href="https://www.onorca.dev/">Orca</a> support for <a href="https://github.com/can1357/oh-my-pi">Oh My Pi</a> via <code>orca://</code></strong><br><br>
  <code>orca orchestration worker-show --dispatch ctx_6e2d31b8-209a-4a47-8d86-289d38e405ab</code><br>
  ↓<br>
  <code>read orca://me</code>
</p>

- **No extra agent turns to check mail.** Questions and reports arrive directly in OMP’s context.
- **Compatible with Orca’s native protocol.** OMP works alongside agents using the standard Orca CLI and skills.
- **Native Orca Chat UI.** Follow the entire subagent workflow, from launch to reply, without reading shell commands.
- **Zero setup.** Activates automatically inside Orca. Leaves other OMP sessions untouched.

<p align="center">
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#usage">Usage</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
  <a href="#manage">Manage</a>
</p>

## Install

Make sure `omp` and `orca` are on your `PATH`, then install the plugin from npm.

```sh
omp plugin install omp-orca
```

Start a **new OMP session** in Orca Chat or a local Orca terminal.

## Usage

Ask OMP in your own words.

> Ask another agent in Orca to review the changes in this checkout for regressions. Leave the files unchanged and report back here.

The plugin asks Orca to start an OMP worker in your checkout. Questions and the final report come back to this conversation.
You can also request a fresh child worktree. Each worker uses its own OMP permissions.

### Working with other agents

Another agent can ask OMP to review a patch and get the report back through Orca.
Only OMP needs the plugin. The other agent keeps its usual tools and instructions.

## How it works

omp-orca lets OMP’s built-in `read` and `write` tools handle `orca://` URLs. The plugin calls the local Orca CLI, so Orca still launches workers and routes messages.

### Before you delegate

Outside Orca, the plugin leaves OMP’s prompt and skill list unchanged.
In Orca Chat or an Orca terminal, it adds [one line](src/guide.ts) to OMP’s prompt.

> To delegate in Orca, read `orca://projects` then write directly to a listed URL. Mail arrives automatically.

That line added **24 tokens** in our [idle session test](test/native.test.ts) on OMP 19.8.16. The list of tools stayed the same.
Inside Orca, OMP skips Orca’s CLI skills during automatic discovery. You can still read them explicitly with `skill://`.

### When you delegate

Launch instructions load when OMP reads `orca://projects`. The response lists the available checkouts, their URLs and the launch options.
OMP writes the task to the URL for the chosen checkout.

<details>
<summary>Compare the Orca CLI and OMP launch steps</summary>

In Orca 1.4.324, the `orca-cli` skill points the agent to the `orchestration` skill for supervised tasks. That guide gives this command for the current workspace. `ORCA` stands for the session's CLI executable.

```text
ORCA orchestration worker-start --environment local --spec "<task>" --worktree current --agent <agent>
```

With omp-orca, the agent uses OMP’s built-in tools. Here, `listedURL` is the URL returned for the chosen checkout.

```js
read({ path: "orca://projects" })
write({ path: listedURL, content: '{"task":"Review my changes for regressions. Leave the files unchanged."}' })
```

</details>

### While the worker is active

Orca normally puts CLI commands and routing instructions before the task.
The plugin verifies the assignment with Orca, then shows a short guide only while the task is active.
The worker reads `orca://me` for status and writes its report to `orca://me/done`. The plugin handles routing IDs and shell quoting.

![Worker instructions in tokens. Orca CLI 1,129. omp-orca 230.](docs/worker-prompt.svg)

In this example, the worker instructions dropped from **1,129 to 230 tokens** (about 80% fewer).
We measured the two texts below with OMP 19.8.16’s tokenizer, excluding the task and shared instructions.

<details>
<summary>Before · Orca worker instructions</summary>

Captured from an Orca terminal. The IDs are placeholders and line wrapping is normalized.
The original worker prompt is from [Orca](https://github.com/stablyai/orca/tree/v1.4.324)
(© 2026 Lovecast Inc., [MIT license](https://github.com/stablyai/orca/blob/v1.4.324/LICENSE)).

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

<details>
<summary>After · omp-orca worker instructions</summary>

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

<details>
<summary>Compare status checks and completion reports</summary>

**Checking status.** The CLI help for `worker-show` requires a dispatch ID.

```text
Usage: orca orchestration worker-show --dispatch <dispatch_id> [--json] [--full]
```

In OMP, the worker reads its own assignment.

```js
read({ path: "orca://me" }) // → {"state":"active"}
```

**Reporting completion.** Orca's original instruction includes all three IDs.

```text
orca orchestration send --from term_<id> --type worker_done --subject '<short status>' --body '<3-sentence summary: what you did, what you found, what remains>' --task-id task_<id> --dispatch-id ctx_<id> --outcome succeeded
```

In OMP, the worker writes the report. The plugin supplies the IDs and checks that Orca accepted it.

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

### When a worker asks a question

If the worker asks “Should I include the UI tests?”, OMP receives the question and a reply URL together.
It can answer with `write` as soon as the message arrives.

<details>
<summary>Follow a question and reply through Orca</summary>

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

In an Orca terminal, the plugin fetches the message when it sees a mailbox notification.
In Orca Chat, it verifies inline messages, removes CLI reply instructions and fetches oversized messages automatically.

## Manage

| Action | Command |
| :--- | :--- |
| Update | `omp plugin upgrade omp-orca` |
| Install a specific release | `omp plugin install omp-orca@0.0.2` |
| Remove | `omp plugin uninstall omp-orca` |

<details>
<summary>Install from GitHub or switch back to npm</summary>

For development, install directly from GitHub. Updates will follow Git.

```sh
omp plugin install github:chaindead/omp-orca
```

To switch back to npm, remove the Git installation first.

```sh
omp plugin uninstall omp-orca
omp plugin install omp-orca
```

</details>

## License

[MIT](LICENSE) © 2026 chaindead
