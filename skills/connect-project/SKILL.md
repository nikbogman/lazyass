---
name: connect-project
description: Connects a project to lazyass by writing and trying its lazyass.toml. Use for "connect this project to lazyass", "set up lazyass here", "make a lazyass config", when lazyass says there is no lazyass.toml or that it is wrong, or to change an existing one.
---

lazyass builds each request in a fresh git worktree of the project. `lazyass.toml`, in the project's root, tells it how to prepare that copy, how to test it and what to leave alone.

If the file exists, change only what was asked or is wrong, then do steps 3 and 4. If there is an old `lazyass.json`, move its settings over and delete it.

## 1. Learn the project

Read, don't guess: the scripts (`package.json`, `Makefile` and the like), the CI workflows, `AGENTS.md` or `CLAUDE.md`, the README, the lockfile and `.gitignore`. List git-ignored files by **name only**. Never open `.env` or other files with secrets.

Then ask the user, in one go, only what is left open. Usually that is what must be off limits, so propose a list.

## 2. Write `lazyass.toml`

Only `check` is required. Leave out what the project doesn't need. Put a short comment above each setting that says why it is so in this project.

```toml
# Tests the code. All must pass before a pull request opens.
check = ["bun run typecheck", "bun test"]

# Prepares a fresh copy of the project.
setup = ["bun install --frozen-lockfile"]

# Git-ignored files the checks or the app need. Agents can't read them.
copy = [".env"]

# Agents must leave these alone.
offLimits = ["migrations/**", ".github/**"]

# Shown in the pull request, never run.
preview = "bun dev"
deploy = "bun run deploy"
```

- `check`: what CI runs, fastest first. It must end by itself, change nothing outside the folder, and never touch production or a real database.
- `setup`: installs exactly what the lockfile says.
- `copy`: as little as possible. No dependencies or build output; `setup` makes those.
- `offLimits`: deployment and CI config, database migrations, backups, generated files. A pattern without `/` matches at any depth. No `!` or `{}`.
- Paths are inside the project, with `/`. No other keys exist, except the `[verify]` table that the `feature-map` skill adds. A table goes last: every line under it belongs to it.
- No secrets in this file. It is committed.

## 3. Check the file

Run `lazyass map` in the project. `lazyass.toml has no "verify"` means that the rest is valid. Any other message about `lazyass.toml` says what to fix.

## 4. Try it

In a new worktree outside the project (`git worktree add --detach <temp folder>`), do what lazyass does: copy in the `copy` files without printing them, run each `setup` command, then each `check` command.

- **Something is missing in the copy:** add it to `setup` or `copy`, and start again with a new worktree.
- **A check fails on the project's own code:** tell the user. Don't drop the check to get a pass.

Remove the worktree with `git worktree remove --force`, also after a failure. A config that was never tried isn't finished.

## 5. Hand it over

Show the file, how long setup and the checks took, and anything that failed. Then offer:

- A pull request with the file. If the project isn't the user's own, ask first whether the file may be in it. It also works uncommitted: add `lazyass.toml` to `.git/info/exclude`.
- If it has a user interface, a feature map, with the `feature-map` skill. With it lazyass can try changes in the running app.
