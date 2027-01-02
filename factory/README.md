# The factory

The `lazyass` command. It builds a request in the background, in its own git worktree, by a few agents that each have one job, and opens a pull request.

You can use the commands below, or say "tell the factory to ..." in an agent session: the [`factory`](../skills/factory/SKILL.md) skill runs them for you.

## Setup

You need git 2.38+, [Bun](https://bun.sh) 1.5+, and `claude` and `gh`, both logged in.

```sh
git clone https://github.com/nikbogman/lazyass.git
cd lazyass/factory
bun link          # puts the lazyass command on your PATH
lazyass install   # links all skills of this repo into Claude Code
```

The command and the skills run from this folder, so keep it. `git pull` updates both. Then [connect a project](#connect-a-project).

## Agents

| | Agent | Job |
|---|---|---|
| <img src="docs/agents/dispatcher.svg" width="40" alt=""> | **Dispatcher** | The one you talk to. Turns your request into a short spec, picks the recipe, and answers when you ask or change something |
| <img src="docs/agents/planner.svg" width="40" alt=""> | **Planner** | Reads the code and splits the spec into tasks |
| <img src="docs/agents/explorer.svg" width="40" alt=""> | **Explorer** | Answers one question about the code, such as what causes a bug or what can be removed |
| <img src="docs/agents/builder.svg" width="40" alt=""> | **Builder** | Writes the code, one task at a time. The only one that changes it |
| <img src="docs/agents/reviewer.svg" width="40" alt=""> | **Reviewer** | Compares the result with the spec, without having seen the work being done |
| <img src="docs/agents/verifier.svg" width="40" alt=""> | **Verifier** | Opens the running app and tries the change, if it can be seen there |

Their instructions are in [agents/](agents).

## Recipes

The Dispatcher picks one:

- **quick**: a Builder makes the change and the project's checks run. For small things. If the work turns out bigger, it continues as a `feature`, unless you gave `--recipe quick`.
- **bugfix**: an Explorer finds the cause, a Builder writes a failing test and then the fix, and a Reviewer checks that behaviour. For something that worked, or should work, and doesn't.
- **cleanup**: an Explorer lists what to remove, a Builder adds missing tests and then removes it, and a Reviewer checks that behaviour didn't change. For what is unused.
- **feature**: a Planner splits the work into tasks, a fresh Builder does each, then a Reviewer and a Builder go back and forth until nothing blocking is left.

Each way the result is a pull request. If lazyass gets stuck after writing code, it is a draft, if GitHub allows drafts for the project. Until it is merged or closed you can ask for changes, and they go into the same one.

If `main` has moved in a way that matters by then, lazyass merges it into the branch first and runs `setup` and the checks again. The pull request says that it was updated, and whether a Builder had to change something for it.

The design is in [docs/spec.md](docs/spec.md), and what isn't built yet in [docs/ideas.md](docs/ideas.md).

## Connect a project

In a Claude session in the project, say "connect this project to the factory". The [`factory-setup`](../skills/factory-setup/SKILL.md) skill works out the settings, tries them in a fresh copy and writes `.lazyass/config.toml` in the project:

```toml
check = ["bun test"]
setup = ["bun install"]
copy = [".env"]
offLimits = ["backups/**"]
preview = "bun dev"
deploy = "bun run deploy"
```

Only `check` is required. A `lazyass.toml` in the project's root, the older place, still works if there is no `.lazyass/config.toml`. A project in your home folder always uses `lazyass.toml`, because `~/.lazyass` is lazyass's own.

- **check**: tests the code
- **quickCheck**: optional, one fast command such as `"bunx eslint"` that the Builder may run on just the files it works on, adding their paths at the end. lazyass still runs every `check` after each task. Write it above any table such as `[verify]`
- **setup**: prepares a fresh copy of the project
- **copy**: git-ignored files the project needs; agents can't read them
- **offLimits**: files agents must leave alone
- **preview**, **deploy**: shown in the pull request, never run
- **level**: `standard`, `strong` or `max`; the lowest [level](docs/spec.md#agents) any agent runs at here. A choice for projects that want stronger models, so it isn't in the example. Write it above any table such as `[verify]`

## Commands

```sh
lazyass start --name sort-by-rating --project my-app add sorting by rating
lazyass start --recipe feature add a settings page   # choose the recipe yourself
lazyass start --level max rewrite the importer       # the strongest model for this one
lazyass start --from sort-by-rating add a star filter  # builds on a feature that isn't merged yet
lazyass status
lazyass status sort-by-rating --wait
lazyass steer sort-by-rating --wait use stars instead   # a change, an answer or a question
lazyass pause sort-by-rating                            # after this task; --now stops at once
lazyass resume sort-by-rating                           # also after a crash, reboot, failed handover or `lazyass failed`; may queue
lazyass cancel sort-by-rating
lazyass update sort-by-rating                          # merge a moved main into a finished feature; may queue
lazyass clean                                          # remove the worktrees of merged features
lazyass map                                            # how far the feature map is behind the code
lazyass map check home.md                              # compare the map with the running app
lazyass app                                            # the same in a page in your browser
```

A message is read at once, while the work goes on, also to a paused feature, which stays paused. A change is made when the current step ends, or at once if it makes that step pointless: then the step is stopped and what its unfinished task did is thrown away. The reply says which. Finished or stuck work takes one too, until its pull request is merged or closed: a question is answered, and a change is built in the same branch and pull request. [More about changing it](docs/spec.md#changing-finished-or-stuck-work). If lazyass has a question, `lazyass status <name>` shows it with the answers to pick from. While the work goes on it says `has a question`; without an answer by the end of the current task, the status becomes `waiting for an answer`. Answer with `steer`, in your own words or with those of an answer. At a Claude usage limit it waits and continues by itself.

`lazyass status <name>` of a running feature also says [what its agent does now](docs/spec.md#the-live-line), and for how long. The page shows the same.

At most 3 features run at a time, across all projects, unless you set another number in `config.toml` in `~/.lazyass` (`LAZYASS_HOME`); the file is optional:

```toml
features = 5 # a whole number of 1 or more
```

The 3 is a guess, not measured against usage limits. A change counts the next time a place is given out, also for features already queued; lowering it stops no running feature. With a wrong value, an unknown key or invalid TOML, `start`, `resume`, an answer and a message to finished or stuck work are refused with the reason, and queued features wait until the file is right.

Another one is `queued`: it starts by itself, first come, first served, when a running one is done, stuck, paused, cancelled, waiting for an answer or killed. `resume`, an answer and a message to finished or stuck work join the queue too, at the end. After a reboot, `lazyass status` gets the queued features waiting again. [More about the queue](docs/spec.md#commands).

Without `--name` the name is made from the first words of the request, or from the date and time if it has no Latin letters. The request can be in any language.

`--project` is a path or the name of a folder next to lazyass. `-` as the request reads it from stdin.

`--level` sets a minimum for one feature: an agent that needs a higher level keeps it, so `standard` never weakens one. It wins over the project's `level`, also when it is lower. With neither, each agent has its usual level. It can't be changed once the feature has started.

`--from <name>` starts a feature from the branch of another one that isn't merged yet. Its pull request shows only its own work and goes to that branch, or to `main` once the other is merged. Merge the other one first. `lazyass status <name>` shows which feature it builds on. [More about building on another feature](docs/spec.md#building-on-another-feature).

When two unfinished features of one project touch the same files, `lazyass status` marks both, and `lazyass status <name>` names the other one and the shared files. Better run them one after the other: pause one until the other is merged. It is only a warning, so nothing stops by itself.

Nothing watches `main` after a feature is finished. If its pull request is still open and `main` has moved, `lazyass update <name>` merges it in when that matters, pushes without force and brings the text up to date. Otherwise it changes nothing and says why. [More about updating](docs/spec.md#updating-from-main).

`lazyass status <name>` also shows what the agents used: their number, their own working time without waiting, and the cost at API prices. With a Claude subscription you pay nothing extra.

A finished feature keeps its worktree until you run `lazyass clean`. It asks `gh` which pull requests are merged, and removes those features' worktrees and local branches. Their status and log stay. It leaves a feature alone, and says why, if it has commits or files that are not in the merged pull request, or a copied file (such as `.env`) that differs from the project's own. Other git-ignored files, such as `node_modules` or notes you put there, are removed without a warning.

State lives in `~/.lazyass` (`LAZYASS_HOME`): worktrees, status and a log per feature.

## The page

`lazyass app` opens a page in your browser where you start, follow, answer, pause and cancel work. It calls a feature a **thread**, and shows it by a title that the Dispatcher writes, in the language of your request. A question comes with answers to tap. The command and the skills keep working beside it, on the same work.

It needs packages of its own, once:

```sh
bun install --cwd path/to/lazyass/app
lazyass app              # Ctrl+C stops the page. Threads go on without it
lazyass app --port 8701  # if another program uses 8700
```

- It shows the projects that have a config and whose folder is next to that of lazyass, and those of features you started anywhere else.
- Only this computer can open it, and only a browser that was let in. `lazyass app` does that with a link that works once, within 10 minutes. On Linux and macOS it also prints such a link, for when no page opens: some browsers can't read the file that leads to it, in `~/.lazyass/tickets`.
- A browser is let in until the page stops. After a new start, or for another browser, run `lazyass app` again: a page that already runs is opened, not started twice. Tabs that are still open then go on, with what you typed in them.
- Programs use the API with the key in `~/.lazyass/key`, which only you can read. To change the key, stop the page, delete that file and start it again.
- After `git pull`, run the install command again and restart the page.

Finished or stuck work takes changes until its pull request is merged or closed. After that, a change is a new request.

## Checking in the app

For `feature` and `bugfix`, lazyass can also try the change in the running app, with made-up data. The [`factory-map`](../skills/factory-map/SKILL.md) skill sets it up; [docs/app-checks.md](docs/app-checks.md) has the details and the limits of its protection.

## Safety

Agents get an allowlist, and nothing is pushed if a commit touches off-limits, git-ignored or copied files. This prevents accidents; it is not a sandbox, because `setup` and `check` run code the Builder wrote.

Copied files are never committed. In `copy` and `offLimits`, a pattern without `/` matches at any depth.

The request, your later messages, chat context and feature state stay on your machine. Only code commits are pushed. The pull request has the title of the work, and its text quotes the spec's goal and assumptions, the task titles, the cause of a bug or what a cleanup listed, the review findings, the Builders' notes and what the Verifier tried. With `--from`, it also names the feature it builds on.

## Working on the code

See [AGENTS.md](AGENTS.md).
