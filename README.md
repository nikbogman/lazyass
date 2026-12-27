# lazyass

Say what you want; get a pull request. See [docs/spec.md](docs/spec.md).

This first slice has the `quick` recipe only: a Dispatcher writes a short spec, a Builder implements it, the project's checks run, and a pull request is opened.

## Setup

Needs Bun, git, `gh` (logged in) and the `claude` CLI.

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
lazyass status
lazyass status sort-by-rating --wait
lazyass cancel sort-by-rating
```

`--project` is a path or the name of a folder next to lazyass. `-` as the request reads it from stdin.

State lives in `~/.lazyass` (`LAZYASS_HOME`): worktrees, status and a log per feature.

## Safety

Agents get an allowlist, and nothing is pushed if a commit touches off-limits, git-ignored or copied files. This prevents accidents; it is not a sandbox, because `setup` and `check` run code the Builder wrote.

The request, chat context, spec and progress stay on your machine. Only code commits are pushed. The pull request text quotes the spec's goal and assumptions and the Builder's notes.
