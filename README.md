# lazyass

Say what you want; get a pull request. See [docs/spec.md](docs/spec.md).

A Dispatcher writes a short spec and picks a recipe:

- **quick**: a Builder makes the change and the project's checks run. For small things.
- **bugfix**: an Explorer finds the cause, a Builder writes a failing test and then the fix, and a Reviewer checks that behaviour. For something that worked, or should work, and doesn't.
- **feature**: a Planner splits the work into tasks, a fresh Builder does each, then a Reviewer and a Builder go back and forth until nothing blocking is left.

Each way the result is a pull request. If lazyass gets stuck after writing code, it is a draft.

## Setup

Needs Bun 1.5 or newer (1.3.8 sometimes hangs while starting on Windows), git, `gh` (logged in) and the `claude` CLI.

```sh
bun link          # puts `lazyass` on PATH
lazyass install   # adds the skill to Claude Code
```

## Connect a project

Add `lazyass.json` to its root:

```json
{
  "setup": ["bun install"],
  "copy": [".env"],
  "check": ["bun test"],
  "preview": "bun dev",
  "deploy": "bun run deploy",
  "offLimits": ["backups/**"]
}
```

Only `check` is required. `copy` brings git-ignored files into the worktree; agents can't read them and they are never committed. `preview` and `deploy` are only quoted in the pull request. A pattern without `/` matches at any depth.

## Use

```sh
lazyass start --name sort-by-rating --project my-app add sorting by rating
lazyass start --recipe feature add a settings page   # choose the recipe yourself
lazyass status
lazyass status sort-by-rating --wait
lazyass steer sort-by-rating --wait use stars instead   # a change, an answer or a question
lazyass pause sort-by-rating                            # after this task; --now stops at once
lazyass resume sort-by-rating
lazyass cancel sort-by-rating
```

A message is read between two steps. If lazyass has a question, the status is `waiting for an answer` and `steer` answers it. At a Claude usage limit it waits and continues by itself.

`--project` is a path or the name of a folder next to lazyass. `-` as the request reads it from stdin.

State lives in `~/.lazyass` (`LAZYASS_HOME`): worktrees, status and a log per feature.

## Safety

Agents get an allowlist, and nothing is pushed if a commit touches off-limits, git-ignored or copied files. This prevents accidents; it is not a sandbox, because `setup` and `check` run code the Builder wrote.

The request, your later messages, chat context and feature state stay on your machine. Only code commits are pushed. The pull request text quotes the spec's goal and assumptions, the task titles or the cause of a bug, the review findings and the Builders' notes.
