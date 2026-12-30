<h1 align="center">Native <a href="https://www.onorca.dev/">Orca</a> support for <a href="https://github.com/can1357/oh-my-pi">Oh My Pi</a></h1>

![omp-orca — Orca and Oh My Pi shake hands](docs/omp-orca.svg)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/worker-status-dark.svg">
    <img src="docs/worker-status.svg" alt="Replace orca orchestration worker-show --dispatch ctx_6e2d31b8-209a-4a47-8d86-289d38e405ab with read orca://me">
  </picture>
</p>

- **No extra agent turns to check mail.** Questions and reports arrive directly in OMP’s context.
- **Compatible with Orca’s native protocol.** OMP works alongside agents using the standard Orca CLI and skills.
- **Native Orca Chat UI.** Follow the entire subagent workflow, from launch to reply, without reading shell commands.
- **Zero setup.** Activates automatically inside Orca. Leaves other OMP sessions untouched.

<p align="center">
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
  <a href="#manage">Manage</a>
</p>

## Quick start

Requires `omp` and `orca` on your `PATH`. Choose one installation method.

<table>
<tr>
<th width="50%">Orca Marketplace</th>
<th width="50%">OMP CLI</th>
</tr>
<tr>
<td align="center">Automatic updates</td>
<td align="center">Manual updates</td>
</tr>
<tr>
<td align="center"><strong><a href="https://orca.dev/plugins/chaindead/omp-orca">Install from Marketplace</a></strong></td>
<td><pre><code>omp plugin install omp-orca</code></pre></td>
</tr>
</table>

To start OMP in Orca, select **+ → OMP**.

## How it works

### One line in OMP’s idle prompt

At startup, omp-orca replaces three Orca skill descriptions with one line.
The diff shows excerpts wrapped for readability.

```diff
- orca-cli
-   Operate Orca-managed worktrees,
-   folder contexts, terminals, repos,
-   automations, worktree comments, and
-   Orca's embedded browser through
-   the `orca` CLI.
- orchestration
-   Run work in separate Orca worker
-   agents and get their results back.
- orca-computer-use
-   Drives the GUI of a local app
-   window in the background through
-   `orca computer`

+ Orca workers can take tasks and report
+ back across repos and branches.
+ Options via read("orca://projects").
```

**+23 tokens, no extra tools** in our [idle session test](test/native.test.ts) with skills disabled.
Launch instructions load when OMP reads `orca://projects`. Worker instructions appear only while a verified assignment is active.

### Start a worker from a checkout URL

> Ask another agent to review my patch in `demo`.

**How OMP delegates the review** · `demo` is the current checkout.

```diff
- read skill://orca-cli
- read skill://orchestration
- orca orchestration worker-start
-   --environment local
-   --worktree current
-   --agent omp
-   --spec "Review my patch"

+ read(path="orca://projects")
+ # [current] demo → orca://projects/demo/workers
+ # web  → orca://projects/web/workers
+ # api  → orca://projects/api/workers
+
+ write(
+  path="orca://projects/demo/workers",
+  content='{"task":"Review my patch"}'
+ )
```

OMP’s built-in `read` lists the checkouts. A single `write` to the exact `/workers` URL for `demo` starts an OMP worker there.
The plugin marks the caller’s workspace with `[current]` when it can verify a unique match.
Choose the project first. For an existing workspace, its URL already selects the branch.
For a separate Git worktree, include `"worktree": "new-child"` alongside `task`.
Orca creates it under the caller’s workspace in the selected repo, using the project’s default base unless you specify `baseBranch`.
Use `"keepOpen": true` to keep the chat available after the report.

Launch receipts explain when to end the turn or check an uncertain start. Questions and reports arrive automatically.

### A worker guide with 79% fewer tokens

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/worker-prompt-dark.svg">
  <img src="docs/worker-prompt.svg" alt="Default Orca instructions use 1,129 tokens. omp-orca instructions use 236.">
</picture>

The worker guide shrank from **1,129 to 236 tokens**. OMP gets short `orca://` instructions while the plugin handles the CLI commands, routing IDs and shell quoting.

<details>
<summary>Compare worker instructions</summary>

**Before · Orca CLI**

> You’re a worker. Your coordinator can’t see this terminal.
> Use the commands below and single-quote message text so the shell leaves backticks and `$()` intact.
>
> **Ask the coordinator** and end your turn.
>
> `orca orchestration ask`<br>
> `--from term_13cac631-9f45-40db-a560-4076af210fd7`<br>
> `--question 'Should I include the UI tests?'`
>
> **Read the answer** when Orca notifies you.
>
> `orca orchestration check`<br>
> `--terminal term_13cac631-9f45-40db-a560-4076af210fd7`
>
> **Report a blocker** if you need the coordinator to intervene.
>
> `orca orchestration send`<br>
> `--from term_13cac631-9f45-40db-a560-4076af210fd7`<br>
> `--type escalation --subject 'Blocked'`<br>
> `--body 'I need access to the UI test fixtures.'`<br>
> `--task-id task_c1609b32-226a-44f5-b770-ccd28bd49064`<br>
> `--dispatch-id ctx_6e2d31b8-209a-4a47-8d86-289d38e405ab`
>
> **Send one final report.** Describe what you did, what you found and what remains. Stop after confirmation.
>
> `orca orchestration send`<br>
> `--from term_13cac631-9f45-40db-a560-4076af210fd7`<br>
> `--type worker_done --subject 'Review complete'`<br>
> `--body 'I reviewed the patch and UI tests. I found no regressions. Nothing is pending.'`<br>
> `--task-id task_c1609b32-226a-44f5-b770-ccd28bd49064`<br>
> `--dispatch-id ctx_6e2d31b8-209a-4a47-8d86-289d38e405ab`<br>
> `--outcome succeeded`

**After · omp-orca**

> You have an active Orca assignment. Read `orca://me` for status.
>
> - **Ask a question.** Write plain text to `orca://me/ask`.
> - **Report a blocker.** Write plain text to `orca://me/blocked`.
> - **Wait for the answer.** End your turn after either message. Replies arrive automatically.
> - **Send one final report.** Write JSON to `orca://me/done` with `outcome`, `subject` and `body`.
>   Describe what you did, what you found and what remains. Stop after confirmation.

_Simplified examples. Original prompts measured with Orca 1.4.324. Plugin prompts measured with OMP 19.9.0._

</details>

### Questions arrive with a reply URL

> **Worker** · Should I include the UI tests?<br>
> **Reply URL** · `orca://messages/m1/reply`

```python
write(
  path="orca://messages/m1/reply",
  content="Yes, include them."
)
```

Questions and reports reach OMP without an extra agent turn to fetch them.
In an Orca terminal, the plugin fetches mail on notification. In Orca Chat, it verifies inline messages against the session’s inbox and fetches oversized messages automatically.

### First-class support for Orca’s Chat UI

```diff
- orca orchestration worker-start
-   --environment local
-   --worktree current --agent omp
-   --spec 'Review my patch.'
+ Task card · Review my patch.

- orca orchestration reply
-   --id msg_8a860f33-260b-4325-bbf0-0d9b393e2397
-   --body 'Yes, include them.'
+ Reply     · Yes, include them.
```

In Orca Chat (ACP), each worker launch appears as a subagent card. Questions and replies appear as chat messages.
The plugin calls the Orca CLI directly, so these actions don’t show up as Bash tool calls.

### Other agents can delegate to OMP

```mermaid
sequenceDiagram
    participant A as Other agent
    participant O as Orca
    participant P as OMP
    A->>O: worker-start --agent omp
    O->>P: Review my patch
    P->>O: worker_done
    O-->>A: Review report
```

Only OMP needs the plugin. The other agent keeps its usual Orca CLI and skills.
When OMP writes to `orca://me/done`, the plugin sends a standard `worker_done` report through Orca.

### Active only in Orca sessions

| Session | Added at idle | Orca CLI skills |
| --- | --- | --- |
| OMP inside Orca | One line | Hidden from auto-discovery |
| OMP outside Orca | None | Unchanged |
| Other agents | None | Unchanged |

At startup, the plugin checks for an Orca Chat session ID or terminal handle.
Globally installed skills stay available to other agents. Inside Orca, OMP can still load a skill explicitly with `read skill://orca-cli`.

## Manage

Orca manages only extensions it installed. Existing manual installations stay under your control.

| Action | Orca Marketplace | OMP CLI |
| :--- | :--- | :--- |
| Update | Automatic with Orca plugin updates | `omp plugin upgrade omp-orca` |
| Install a specific release | — | `omp plugin install omp-orca@<tag>` |
| Remove | `OMP Orca: Uninstall managed extension` | `omp plugin uninstall omp-orca` |

Removing the Orca plugin alone leaves the OMP extension installed.

## License

[MIT](LICENSE) © 2026 chaindead

<p align="center">
  <a href="https://www.npmjs.com/package/omp-orca"><img alt="npm version" src="https://img.shields.io/npm/v/omp-orca?style=flat-square&amp;color=CB3837"></a>
  <a href="https://www.npmjs.com/package/omp-orca"><img alt="Monthly npm downloads" src="https://img.shields.io/npm/dm/omp-orca?style=flat-square&amp;color=6155B3"></a>
  <a href="https://visitorbadge.io/status?path=chaindead%2Fomp-orca"><img alt="views" src="https://api.visitorbadge.io/api/visitors?path=chaindead%2Fomp-orca&amp;label=views&amp;countColor=%23087EA4&amp;style=flat-square&amp;labelStyle=none"></a>
</p>
