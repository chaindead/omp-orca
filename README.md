# omp-orca

Delegate work across local [Orca](https://www.onorca.dev/) projects from [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP). Workers use an existing checkout or a new child worktree. Their questions and results arrive in your original conversation.

## Install

You need Git, OMP and the Orca CLI on your PATH, plus SSH access to this repository. Disable `oh-my-orca` first if installed.

```sh
omp plugin install git@github.com:chaindead/omp-orca.git
```

Start a **new OMP session** in Orca Chat or an Orca terminal.

## Why use omp-orca?

You're about to remove `displayName` from an API response. Does the `web` client still read it? Orca can start a reviewer in that repository. The plugin keeps the CLI instructions and routing IDs out of the agents' task context.

### The coordinator delegates a check

With the Orca CLI, the coordinator looks up the launch syntax, finds the right checkout and builds a command.

With the plugin, OMP starts with a short hint that added [24 tokens in our test](test/native.test.ts). The coordinator reads the project list on demand, picks `web` on `main` and sends the question in one write.

### The worker reviews the code

Orca normally puts a CLI reference, quoting rules and routing IDs before the task. The worker needs those IDs again to report back.

The plugin shows a short guide only while the assignment is active. The worker submits its finding and a file reference in one report. The plugin supplies the IDs and checks that Orca accepted it.

### Workers clarify scope

Suppose the reviewer delegates part of the check to a helper. The helper asks, “Do test fixtures count?” With the CLI, the reviewer reads a notification and addresses the reply by message ID.

With the plugin, the question arrives in the reviewer's conversation with a reply address. The reviewer answers “Only production code” and the same helper continues.

## Usage

Ask OMP in plain language. Replace `web` with a local project in Orca.

> Use the Orca protocol. Ask a reviewer in web on main whether production code still reads displayName from the profile API. Include file references and leave files unchanged.

Each worker runs with the permissions of its own OMP session.

## Update or remove

- Update with `omp plugin upgrade omp-orca`.
- Remove with `omp plugin uninstall omp-orca`.
