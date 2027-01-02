# The factory

The `lazyass` command, TypeScript on Bun. What it does and why is in [docs/spec.md](docs/spec.md).

## Glossary

| Term | Meaning |
|---|---|
| **Feature** | One request and all work for it, bug fixes included. Has a name, a branch `lazyass/<name>` and a worktree. |
| **Thread** | What users read for a feature: on the page, in the API, the docs, the skills and everything the command prints. The code, its comments, the spec and what agents are told say feature. So does the key `features` in `config.toml`. |
| **Title** | What the Dispatcher calls a feature, for people. Only the page and the pull request show it. Two features can have the same one, so everything else uses the name. |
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

- `guards.ts`, `errors.ts`, `paths.ts`, `process.ts`: checking data from outside, refusals, where everything is, running programs
- `config.ts`, `state.ts`, `patterns.ts`, `step.ts`, `reason.ts`, `lock.ts`, `live.ts`: a project's config, what is saved of a feature, the paths that a project or a plan names, what a feature is doing in words and what its agent does right now, why one is stuck in words that may be shown anywhere, the locks
- `git.ts`, `branch.ts`: running git, and a feature's branch with the rules on what may be pushed
- `agents/`: the adapter and its usage limits, `roles.ts` with what each agent hands back, `permissions.ts` with what it may do, prompts, parsers, and `files.ts` for the Markdown they are given and write
- `app-checks/`: starting and stopping the project's app, the Verifier's step, the feature map and its check. `browser.ts` is the Verifier's MCP server: `browser-tools.ts` has its tools, `screens.ts` does them, `outline.ts` puts a page in words, `chromium.ts` runs the browser
- `recipes/`: the steps of a build, bugfix, cleanup and feature, and the review loop they share
- `run/`: one run from start to pull request, its setup, updating from main, the queue for a place to run, its messages, and how it ends. A message is read in `reading.ts`, next to whatever runs, and what it changes is applied in `steer.ts`, between two steps. A change can stop the step (`stoppable` in `end.ts`), and a paused feature has a process that only reads (`readPaused`). `end.ts`, `mail.ts`, `steer.ts` and `pull-request.ts` are lower down: agents and recipes use them to stop, wait and read messages
- `actions/`: what a user can do with features. An action does the work and returns data; `allowed.ts` has the conditions for it, and `untouched.ts` looks at whether finished work is still as its run left it
- `commands/`: one file per command; `cli.ts` picks one. `app.ts` (`lazyass app`) loads the page from `../app`
- `api/`: the same over HTTP, behind a key, and only on this computer unless `lazyass app --public` says otherwise. `types.ts` is shared with the page and imports nothing; `thread.ts` picks what of the state is shown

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

[.lazyass/config.toml](../.lazyass/config.toml) connects this repo to the factory. The `lazyass` command and the skills must then run from a second clone, or a change here would change the factory while it works. Update that clone with `git pull` when no feature is running.

## Rules

- Agents must never read or commit secrets, off-limits or copied files, and never push. The checks for that are in `branch.ts`, `patterns.ts` and each agent's permissions: don't loosen them.
- Nothing a check prints, and nothing the user wrote, goes into a pull request.
- `agents/*.md` and `recipes/*.md` are read by the code: headings and frontmatter are a format.
- Tests must not use a real agent, account or `~/.lazyass`.
