# The factory

The `lazyass` command, TypeScript on Bun. What it does and why is in [docs/spec.md](docs/spec.md).

## Glossary

| Term | Meaning |
|---|---|
| **Feature** | One request and all work for it, bug fixes included. Has a name, a branch `lazyass/<name>` and a worktree. |
| **Thread** | What the API and the page call a feature. The code and the command keep saying feature. |
| **Recipe** | The fixed chain of agents, loop and limits for one kind of work. |
| **Agent** | A role: what it reads, what it writes and what it may not do. |
| **Adapter** | The only part that knows how to start a vendor's coding agent. |
| **Level** | How capable a model an agent needs: `standard`, `strong` or `max`. The adapter maps levels to models. |
| **Round** | One review and the fixes that follow it. |
| **Blocking finding** | Breaks the spec or causes a bug. Anything else is a **note**. |
| **Feature state** | The files describing a feature: request, spec, plan, progress, findings. |
| **Feature map** | Files in a project that describe its screens, for the Verifier. |
| **Queue** | The features waiting for a place to run (3, or what `config.toml` sets), first come, first served. |

## Working on the code

`src/`, from the bottom up:

- `guards.ts`, `paths.ts`, `process.ts`, `state.ts`, `git.ts`: checking data from outside, where the repo is, running programs, saved state, git and the rules on what may be pushed
- `agents/`: the adapter, what each agent hands back and may do, prompts, parsers
- `app-checks/`: the browser, starting and stopping the project's app, the Verifier's step, the feature map
- `recipes/`: the steps of a build, bugfix, cleanup and feature
- `run/`: one run from start to pull request, its setup, updating from main, the queue for a place to run, its messages, and how it ends. `end.ts`, `mail.ts` and `steer.ts` are lower down: agents and recipes use them to stop, wait and read messages
- `actions/`: what a user can do with features. An action does the work and returns data; `allowed.ts` has the conditions for it
- `commands/`: one file per command; `cli.ts` picks one. `app.ts` (`lazyass app`) loads the page from `../app`
- `api/`: the same over HTTP, only on this computer and behind a key. `types.ts` is shared with the page and imports nothing; `thread.ts` picks what of the state is shown

`../app/` is the page of `lazyass app`: a package of its own, with React. `server/` builds and serves it next to the API, `page/` runs in the browser. It imports from `src/`. Only `commands/app.ts` knows of it, and only when that command runs, so every other command works without its packages. Its checks and tests are in this folder, and the rules below hold for it too, except the one on dependencies.

Run from this folder:

```sh
bun install && bun install --cwd ../app
bun run check   # types, lint, format
bun run fix     # what lint and format can fix
bun run test    # everything, about 3 minutes on Windows; one file: bun test test/quick.test.ts
bun test/run.ts # everything, in WSL if it has Bun in ~/.bun: about 15 seconds
```

- Use what Bun has built in, then `node:` modules. No runtime dependencies.
- Start processes with `Bun.spawn` or `Bun.spawnSync`, never `node:child_process`. Run git through `src/git.ts`.
- `node:fs` is right for folders, links, renames and synchronous writes, which Bun has no own version of.
- Modules import in one direction. The linter fails on a loop.
- Data from outside (files, arguments, JSON, an agent's output) is `unknown` until one parser has checked it. No `any` and no `as` past that point.
- Tests run the real command against a temporary repository with a fake agent. Test what a user can see, not internal functions.
- It has to work on Windows and Linux.

## lazyass builds itself

[lazyass.toml](../lazyass.toml) connects this repo to the factory. The `lazyass` command and the skills must then run from a second clone, or a change here would change the factory while it works. Update that clone with `git pull` when no feature is running.

## Rules

- Agents must never read or commit secrets, off-limits or copied files, and never push. The checks for that are in `git.ts` and in each agent's permissions: don't loosen them.
- Nothing a check prints, and nothing the user wrote, goes into a pull request.
- `agents/*.md` and `recipes/*.md` are read by the code: headings and frontmatter are a format.
- Tests must not use a real agent, account or `~/.lazyass`.
