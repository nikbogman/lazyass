# lazyass

Two parts that don't depend on each other: `skills/` (Markdown that agents in a chat follow) and `factory/` (the `lazyass` command, TypeScript on Bun). Everything for the code lives in `factory/`, its config included.

## Words

A **feature** is one request and all work for it. A **recipe** (quick, bugfix, feature) is its fixed chain of **agents**. The **adapter** is the only part that knows a vendor's CLI. More in `factory/docs/spec.md`.

## Working on the code

`src/`, from the bottom up:

- `guards.ts`, `paths.ts`, `process.ts`, `state.ts`, `git.ts`: checking data from outside, where the repo is, running programs, saved state, git and the rules on what may be pushed
- `agents/`: the adapter, what each agent hands back and may do, prompts, parsers
- `app/`: the browser, the project's running app, the Verifier's step, the feature map
- `recipes/`: the steps of a build, bugfix and feature
- `run/`: one run from start to pull request, its messages, and how it ends. `end.ts`, `mail.ts` and `steer.ts` are lower down: agents and recipes use them to stop, wait and read messages
- `commands/`: one file per command; `cli.ts` picks one

Run from `factory/`:

```sh
bun install
bun run check   # types, lint, format
bun run fix     # what lint and format can fix
bun run test    # everything, about 2.5 minutes; one file: bun test test/quick.test.ts
```

- Use what Bun has built in, then `node:` modules. No runtime dependencies.
- Start processes with `Bun.spawn` or `Bun.spawnSync`, never `node:child_process`. Run git through `src/git.ts`.
- `node:fs` is right for folders, links, renames and synchronous writes, which Bun has no own version of.
- Modules import in one direction. The linter fails on a loop.
- Data from outside (files, arguments, JSON, an agent's output) is `unknown` until one parser has checked it. No `any` and no `as` past that point.
- Tests run the real command against a temporary repository with a fake agent. Test what a user can see, not internal functions.
- It has to work on Windows and Linux.

## Rules

- Agents must never read or commit secrets, off-limits or copied files, and never push. The checks for that are in `git.ts` and in each agent's permissions: don't loosen them.
- Nothing a check prints, and nothing the user wrote, goes into a pull request.
- `agents/*.md` and `recipes/*.md` are read by the code: headings and frontmatter are a format.
- Tests must not use a real agent, account or `~/.lazyass`.
