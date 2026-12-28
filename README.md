# lazyass

My workflow for building software with AI agents.

## How it works

I ask for something from any Claude session ("tell lazyass to ..."). It is built in the background, in its own git worktree, by a few agents that each have one job.

### Agents

| | Agent | Job |
|---|---|---|
| <img src="docs/agents/dispatcher.svg" width="40" alt=""> | **Dispatcher** | The one I talk to. Turns my request into a short spec, picks the recipe, and answers when I ask or change something |
| <img src="docs/agents/planner.svg" width="40" alt=""> | **Planner** | Reads the code and splits the spec into tasks |
| <img src="docs/agents/explorer.svg" width="40" alt=""> | **Explorer** | Answers one question about the code, such as what causes a bug |
| <img src="docs/agents/builder.svg" width="40" alt=""> | **Builder** | Writes the code, one task at a time. The only one that changes it |
| <img src="docs/agents/reviewer.svg" width="40" alt=""> | **Reviewer** | Compares the result with the spec, without having seen the work being done |
| <img src="docs/agents/verifier.svg" width="40" alt=""> | **Verifier** | Opens the running app and tries the change, if it can be seen there |

Their instructions are in [agents/](agents).

### Recipes

The Dispatcher picks one:

- **quick**: a Builder makes the change and the project's checks run. For small things.
- **bugfix**: an Explorer finds the cause, a Builder writes a failing test and then the fix, and a Reviewer checks that behaviour. For something that worked, or should work, and doesn't.
- **feature**: a Planner splits the work into tasks, a fresh Builder does each, then a Reviewer and a Builder go back and forth until nothing blocking is left.

Each way the result is a pull request. If lazyass gets stuck after writing code, it is a draft. The whole design is in [docs/spec.md](docs/spec.md).

## Setup

You need Bun 1.5+, git, `gh` and `claude`, with the last two logged in.

```sh
git clone https://github.com/nikbogman/lazyass.git
cd lazyass
bun link
lazyass install
```

## Connect a project

In a Claude session in the project, say "connect this project to lazyass". The `connect-project` skill works out the settings, tries them in a fresh copy and writes `lazyass.toml` to the project's root:

```toml
check = ["bun test"]
setup = ["bun install"]
copy = [".env"]
offLimits = ["backups/**"]
preview = "bun dev"
deploy = "bun run deploy"
```

Only `check` is required.

- **check**: tests the code
- **setup**: prepares a fresh copy of the project
- **copy**: git-ignored files the project needs; agents can't read them
- **offLimits**: files agents must leave alone
- **preview**, **deploy**: shown in the pull request, never run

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
lazyass map                                            # how far the feature map is behind the code
lazyass map check home.md                              # compare the map with the running app
```

A message is read between two steps. If lazyass has a question, the status is `waiting for an answer` and `steer` answers it. At a Claude usage limit it waits and continues by itself.

`--project` is a path or the name of a folder next to lazyass. `-` as the request reads it from stdin.

State lives in `~/.lazyass` (`LAZYASS_HOME`): worktrees, status and a log per feature.

## Checking in the app

Optional, for `feature` and `bugfix`:

```toml
[verify]
map = "docs/features"
start = "bun scripts/verify.ts"
hosts = ["image.tmdb.org"]
```

If the Planner or Explorer says the change can be seen, a clean review is followed by a Verifier that tries it in a headless Edge, Chrome or Chromium (`LAZYASS_BROWSER` picks one). What it finds broken goes back to a Builder. The pull request says what was checked, or why not. Screenshots stay in `~/.lazyass/features/<name>/screenshots`.

`map` is a folder with `README.md` (how to sign in, the test account, the screens) and one Markdown file per feature. `hosts` are other sites the app may load from.

The contract of `start`:

- It runs in the worktree and brings the app up from nothing, with made-up data only.
- When the app is usable it prints a line `ready http://127.0.0.1:<port>`, within 3 minutes. No other address is accepted.
- It stays in the foreground. lazyass kills its process tree afterwards.
- What it writes in the worktree is thrown away: untracked files are removed and tracked ones reset (git-ignored files stay).

Protected: the Verifier has no shell, and its browser has its own empty profile, runs no scripts or file access for the agent, and resolves only `127.0.0.1` and `hosts`, so not the internet, the LAN or `localhost`. Not protected: **other services on 127.0.0.1** can be reached by the app's pages, and `start` runs code the Builder may have written, with your rights.

## Keeping the map true

Each file of the map but `README.md` starts with what it describes:

```
---
covers: ui/pages/Home.tsx, ui/components/Card*
checked: 2026-12-27
---
```

`covers` is a comma separated list of paths and globs from the project root (`*` stays in one folder, `**` doesn't). `checked` is when the file was last compared with the app: changing it makes a commit that touches the file.

`lazyass map` needs no agent: it lists the map files whose covered files changed since the last commit that touched them. When a feature is done, `lazyass status <name>` counts those on its branch.

`lazyass map check` runs `start` **in your project folder itself**, uncommitted work included, and has an agent compare the map (all of it, or the files named) with the app. It reports and changes nothing; the agent can't read git-ignored files. What `start` writes in your folder stays. Screenshots and logs are in `~/.lazyass/maps`.

## Safety

Agents get an allowlist, and nothing is pushed if a commit touches off-limits, git-ignored or copied files. This prevents accidents; it is not a sandbox, because `setup` and `check` run code the Builder wrote.

Copied files are never committed. In `copy` and `offLimits`, a pattern without `/` matches at any depth.

The request, your later messages, chat context and feature state stay on your machine. Only code commits are pushed. The pull request text quotes the spec's goal and assumptions, the task titles or the cause of a bug, the review findings, the Builders' notes and what the Verifier tried.
