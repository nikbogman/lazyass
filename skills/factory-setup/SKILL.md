---
name: factory-setup
description: Connects a project to lazyass by writing and trying its .lazyass/config.toml. Use for "connect this project to lazyass" or "to the factory", "set up lazyass here", "make a lazyass config", when lazyass says there is no config or that it is wrong, to change an existing one, or to set a project's model level, as in "always use the strongest model here".
---

lazyass builds each request in a fresh git worktree. `.lazyass/config.toml`, in the project, says how to prepare and test that copy, and what to leave alone.

If the file exists, change only what was asked or is wrong, then do steps 3 and 4. If there is an old `lazyass.json`, move its settings over and delete it. An old `lazyass.toml` in the root still works. To move it, if the user wants that:

1. `mkdir -p .lazyass`
2. `git mv lazyass.toml .lazyass/config.toml`. If git says it is not under version control, use `mv`, and name the new file instead of the old one in `.git/info/exclude`.
3. A feature map can move too: `git mv docs/features .lazyass/map`, or `mv` if it isn't in git. Then take `map` under `[verify]` out.

**A project in the home folder**, or any whose `.lazyass/` is lazyass's own folder (`~/.lazyass`, or `LAZYASS_HOME`), keeps its config in `lazyass.toml` in the root: `.lazyass/config.toml` there has the settings of lazyass itself. Read `lazyass.toml` for `.lazyass/config.toml` below, and never move it.

## 1. Learn the project

Read the scripts (`package.json`, `Makefile` and the like), the CI workflows, `AGENTS.md` or `CLAUDE.md`, the README, the lockfile and `.gitignore`. List git-ignored files by **name only**. Never open `.env` or other files with secrets.

Then ask the user, in one go, only what is left open. Usually that is what is off limits: propose a list.

## 2. Write `.lazyass/config.toml`

If `git check-ignore .lazyass/config.toml` names it, take that rule out: the folder is committed. `git check-ignore -v` says which file has it.

Only `check` is required. Leave out what the project doesn't need. Above each setting, a short comment says why it is so in this project.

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
- `copy`: as little as possible. Dependencies and build output come from `setup`.
- `offLimits`: deployment and CI config, database migrations, backups, generated files.
- Patterns: inside the project, with `/`. One without `/` matches at any depth. No `!` or `{}`.
- `level`: write it only if the user asks for a level for the project, above any table such as `[verify]`, as in `level = "max"`. It is `standard`, `strong` or `max` ("the strongest model" is `max`, "a stronger model" is `strong`), and a minimum: an agent that needs a higher level keeps it, so `standard` never weakens one. Without it, each agent has its usual level. `lazyass start --level` wins over it, also when lower. It is read at `start`, so an edit affects only new threads (a thread is one request and its work); a started thread's level can't be changed. It also applies to the Mapper in `lazyass map check`.
- `quickCheck`: worth it only when `check` is slow. One fast command, not chained, that ends by itself, changes nothing outside the project and takes file paths from the project's root at its end, such as `quickCheck = "bunx eslint"`. The Builder may run it on just the files it works on; lazyass still runs every `check` after each task. Write it above any table such as `[verify]`.
- No other keys exist, except the `[verify]` table that the `factory-map` skill adds. Keep that table last: every line under it belongs to it.
- The file is committed, so no secrets in it.

## 3. Check the file

Run `lazyass map` in the project. `.lazyass/config.toml has no "verify"` means that the rest is valid. Any other message about that file says what to fix.

## 4. Try it

In a new worktree outside the project (`git worktree add --detach <temp folder>`), do what lazyass does: copy in the `copy` files without printing them, run each `setup` command, then each `check` command. With `quickCheck`, also run it once with one or two files added.

- **Something is missing:** add it to `setup` or `copy`, and start again in a new worktree.
- **A check fails on the project's own code:** tell the user, and keep the check.

Remove each worktree with `git worktree remove --force`, also after a failure. Done when all commands have run in one fresh worktree, and none fails because of the config.

## 5. Hand it over

Show the file, how long setup and the checks took, and anything that failed. Then offer:

- A pull request with the file. If the project isn't the user's own, ask first whether the file may be in it. It also works uncommitted: add `.lazyass/config.toml` to `.git/info/exclude`.
- If it has a user interface, a feature map, with the `factory-map` skill, so that lazyass can try changes in the running app.
