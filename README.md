# omp-orca

Delegate work across local [Orca](https://www.onorca.dev/) projects from [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP). Ask for a review in another checkout or give a worker a fresh child worktree. Questions and reports come back to the original conversation.

The plugin adds the `orca://` protocol to OMP's built-in `read` and `write` tools. It works in Orca Chat over ACP and in an OMP terminal inside Orca. Orca manages the worker sessions, Git worktrees, nesting limits and message delivery.

## Install

You need Git, OMP and the Orca CLI on your PATH. The plugin has been tested with OMP 19.8.15 and Orca 1.4.324 on macOS. Add your local projects in Orca and configure OMP with a working model. Disable any other Orca mailbox consumer such as `oh-my-orca` first.

```sh
git clone https://github.com/chaindead/omp-orca.git
cd omp-orca
omp --offline plugin link "$PWD"
omp --offline plugin list
```

Look for `omp-orca` in the list. The link is global for your OMP user. Keep the checkout in place. Start a **new OMP session inside Orca** after installing or updating.

To update, run `git pull --ff-only` in the plugin checkout. To remove the link, run `omp --offline plugin uninstall omp-orca`.

## Try it

Replace `web` with a project in Orca. Ask OMP in plain English.

> Use the Orca protocol. Have one reviewer check the test scripts in the web project on main. Report which script runs the unit tests. No edits or installations.

For an isolated checkout, try this request.

> Have one reviewer in a fresh child worktree of web based on main verify the package name and report the current branch. Skip setup and leave the files unchanged.

The worker can ask for clarification, report a blocker or send a result. Reply in the original conversation. A worker can delegate a subtask when explicitly asked, subject to Orca's own depth limit.

## Protocol

Read `orca://projects` for project names, checkouts, assignment URLs and launch options. Write JSON to the exact URL for the selected checkout, for example `orca://projects/web/workers`. One write requests one OMP worker. Use OMP's native write tool to see the receipt.

Only `task` is required. This request runs in the listed checkout.

```json
{"task":"Review the package scripts and report the unit test command. Do not edit files."}
```

To create a child worktree, use the same URL with `"worktree": "new-child"`. The URL selects the repository. The caller's Orca workspace is the parent. The listed checkout does not set the base branch.

```json
{
  "task": "Check the package name and report the current branch. Do not edit files.",
  "worktree": "new-child",
  "name": "manifest-check",
  "baseBranch": "main",
  "taskTitle": "Verify package identity",
  "setup": "skip"
}
```

### Launch options

Omitted options are left to Orca. The plugin fixes the agent to OMP and the environment to local. It supplies repository and dispatch identities internally.

| Field | Meaning when supplied | When omitted |
| --- | --- | --- |
| `task` | Worker instructions, passed as the Orca task specification | Required |
| `worktree` | `"new-child"` creates a child workspace | Use the exact listed checkout |
| `name` | Requested worktree name for a child. On an existing checkout it is a local worker label only. | Orca names the child |
| `baseBranch` | Base ref for a child | Repository default base |
| `displayName`, `comment` | Child workspace label and comment | Orca defaults |
| `setup` | Child setup policy, one of `"inherit"`, `"skip"`, `"run"` | Orca applies its project setup policy |
| `taskTitle` | Task title, independent of the worktree name | Orca chooses the title |
| `model`, `effort` | OMP model selection and optional effort. Setting effort requires a model. | Configured model settings |
| `timeoutMs` | Positive integer for worker readiness in milliseconds | Orca's readiness timeout, 60 seconds in the tested version |
| `keepOpen` | `true` requests retention. `false` leaves Orca's policy in effect. | Orca normally retains workers in new workspaces |

**Setup can execute project code.** Use `"setup": "run"` only when authorized to run project hooks, including shared commands that Orca might otherwise skip.

A launch receipt gives the worker URL and launch state. For a new child, `checkoutAtLaunch` records the first verified branch. Orca may rename it. Ask the worker for the current branch when it matters. A launch receipt alone does not confirm task completion.

### Messages and status

| Operation | URL |
| --- | --- |
| Read workers or one worker's status | `orca://workers` or the returned `orca://workers/w1` |
| Send a clarification | Write text to the worker's `/message` URL |
| Read message history | `orca://inbox` |
| Answer a question | Write text to the message's `/reply` URL |
| Check an active assignment | `orca://me` |
| Ask, report a blocker or share progress | Write text to `orca://me/ask`, `orca://me/blocked` or `orca://me/progress` |
| Finish an assignment | Write JSON with `outcome` (`succeeded` or `failed`), `subject` and `body` to `orca://me/done` |

Mail arrives automatically. If a launch returns `outcome_unknown`, check the worker URL and Orca before considering a retry. The plugin never automatically starts a replacement.

## Scope and privacy

- Only ready local projects and their eligible checkouts appear in the list. The plugin does not scan project files for descriptions or expose an arbitrary CLI endpoint.
- OMP gets a short delegation hint. Detailed launch instructions are available on demand. Worker instructions are active only for a verified assignment.
- The plugin hides overlapping Orca skills from automatic discovery and replaces native transport messages with the task or scoped mail in model context. Internal routing IDs stay in session state. Original Orca and OMP history can still contain native transport data.
- Workers have the permissions of their OMP sessions. A read-only request is an instruction to the worker. Use the host's permission controls for enforcement.

## Test

With Bun, Node.js and OMP on your PATH, run `bun run test`. The suite includes isolated OMP sessions using a local mock model provider and simulated Orca responses. It does not launch real Orca workers or require a model API key.
