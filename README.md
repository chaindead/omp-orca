# omp-orca

Delegate work across local [Orca](https://www.onorca.dev/) projects from [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP). Workers use an existing checkout or a new child worktree. Their questions and results arrive in your original conversation.

## Install

You need Git, OMP and the Orca CLI on your PATH, plus SSH access to this repository. Disable `oh-my-orca` first if installed.

```sh
omp plugin install git@github.com:chaindead/omp-orca.git
```

Start a **new OMP session** in Orca Chat or an Orca terminal.

## Usage

Ask OMP in plain language. Replace `web` with a local project in Orca.

> Use the Orca protocol. Have one reviewer in a fresh child worktree of web based on main identify the unit test command. Skip setup and leave files unchanged.

To see available checkouts and launch options, ask OMP to read `orca://projects`. Each worker runs with the permissions of its own OMP session.

## Update or remove

- Update with `omp plugin upgrade omp-orca`.
- Remove with `omp plugin uninstall omp-orca`.
