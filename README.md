# ![omp-orca — Orca and Oh My Pi shake hands](docs/omp-orca.svg)

<p align="center">
  <strong>Make <a href="https://www.onorca.dev/">Orca</a> feel native to <a href="https://github.com/can1357/oh-my-pi">Oh My Pi</a>.</strong>
</p>

<p align="center">
  omp-orca replaces Orca’s orchestration skills and long prompts with OMP’s built-in <code>read</code> and <code>write</code> tools.<br>
  It adds just one line to the idle prompt and loads instructions on demand.
</p>

<p align="center">
  The plugin keeps Orca’s protocol intact, so OMP can work alongside any other agent in Orca.
</p>

<p align="center">
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#usage">Usage</a> &nbsp;·&nbsp;
  <a href="#why-use-omp-orca">How it works</a> &nbsp;·&nbsp;
  <a href="#update-or-remove">Manage</a>
</p>

## Install

You need OMP and the Orca CLI on your `PATH`.

> [!IMPORTANT]
> If you use `oh-my-orca`, disable it first so only one plugin reads your Orca messages.

Install the latest stable release from npm.

```sh
omp plugin install omp-orca
```

To install a specific release, use `omp plugin install omp-orca@0.0.2`.
If you installed from Git, run `omp plugin uninstall omp-orca` before switching to npm.

Start a **new OMP session** in Orca Chat or an Orca terminal.

## Usage

Ask in your own words. No special syntax or Orca UUIDs required.

> Have another agent review my changes for regressions. Ask me if anything is unclear. Leave the files unchanged.

You can request an existing checkout or a fresh child worktree. Each worker uses its own OMP permissions.

## Why use omp-orca?

### 🧭 Starting a worker

Orca's `orca-cli` guide sends the coordinator to a second skill. With the plugin, every OMP session starts with [one short hint](src/guide.ts).

| Orca CLI guide | omp-orca hint |
| :--- | :--- |
| “If the user wants the result back, or wants you to supervise or wait, use the `orchestration` skill instead.” | “To delegate in Orca, read `orca://projects` then write directly to a listed URL. Mail arrives automatically.” |

The plugin hides overlapping Orca skills from automatic discovery. It loads checkout names and launch options on demand. The hint added [24 tokens in our idle prompt test](test/native.test.ts).

<details>
<summary>Compare launch examples</summary>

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

### 📥 Worker instructions

Orca normally puts shell quoting rules, mailbox commands and routing IDs before `=== TASK ===`. The plugin verifies the assignment and shows a shorter guide only while the task is active.

![Worker instructions in tokens. Orca CLI 1,129. omp-orca 230.](docs/worker-prompt.svg)

The worker instructions drop from **1,129 to 230 tokens** (about 80% fewer). We measured the two prompts below with OMP 19.8.16's tokenizer, excluding the task and shared instructions.

<details>
<summary>Before · Full Orca worker prompt</summary>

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
<summary>After · Full omp-orca worker guide</summary>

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

The worker reads `orca://me` for status and reports to `orca://me/done`. The plugin handles the routing IDs and checks that Orca accepted the report.

<details>
<summary>Compare status and report calls</summary>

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

### 💬 Questions and replies

A helper asks its parent, “Should I include the UI tests?” In a terminal, Orca can send the parent this notification first.

> You have 1 orchestration message. Run `orca orchestration check --terminal term_<id>`.

The parent must run the command to see the question, then reply by message ID.

> [!TIP]
> With omp-orca, the question appears directly in the parent's conversation with a reply address. The parent can answer immediately without calling a tool to fetch the message.

<details>
<summary>See the full exchange</summary>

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

| Action | Command |
| :--- | :--- |
| Update | `omp plugin upgrade omp-orca` |
| Remove | `omp plugin uninstall omp-orca` |

For development, you can install directly from GitHub.
Upgrades then follow Git instead of npm releases.

```sh
omp plugin install github:chaindead/omp-orca
```

## License

[MIT](LICENSE) © 2026 chaindead
