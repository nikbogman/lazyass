# lazyass

My workflow for building software with AI agents. It has two parts:

- **Skills** I use in my agent sessions, such as planning work together before anything is built.
- **A factory**, the `lazyass` command, that builds one request in the background and opens a pull request.

| The work | What I say | What happens |
|---|---|---|
| Small and clear | "tell the factory to ..." | The factory builds it by itself |
| Big, or not decided yet | "let's plan the work for ..." | We plan it together, then agents build the tasks side by side in [Orca](#plan-together-build-in-orca) |

## Skills

| Skill | Say | What it does |
|---|---|---|
| [lets-plan](skills/lets-plan/SKILL.md) | "let's plan the work for ..." | Discusses the work with me, records the decisions, splits it into tasks and has them built |
| [factory](skills/factory/SKILL.md) | "tell the factory to ..." | Hands a request to the factory, and steers it |
| [factory-setup](skills/factory-setup/SKILL.md) | "connect this project to the factory" | Writes the project's config and tries it |
| [factory-map](skills/factory-map/SKILL.md) | "make a feature map" | Describes the app's screens, so that the factory can try changes in the running app |

`lets-plan` works without the factory.

## Setup

You need git, Bun 1.5+ and `claude`, logged in. The factory also needs `gh`, logged in.

```sh
git clone https://github.com/nikbogman/lazyass.git
cd lazyass/factory
bun link
lazyass install   # links the skills into Claude Code
```

`lets-plan` uses `grilling`, `domain-modeling` and `writing-for-agents` from [Matt Pocock's skills](https://github.com/mattpocock/skills). In Claude Code: `/plugin install mattpocock-skills@claude-plugins-official`.

## Plan together, build in Orca

Orca runs each agent in its own git worktree and shows them side by side. Once per machine, install its skill, and once per project, add the project:

```sh
orca skills install --skill orchestration
orca repo add --path path/to/my-app
```

Then, in an Orca chat in the project:

1. **Say what you want.** "Let's plan the work for shared watchlists."
2. **Discuss.** It reads the code first, then asks in rounds, each question with a recommended answer. Important decisions go into the project's docs.
3. **Read the plan.** It is in `scratch/`, which git ignores:

   ```
   scratch/shared-lists/
     spec.md                 what and why, one page
     tasks/01-share-link.md  what, done when, proof; later its report
     tasks/02-invite.md
     tasks/03-permissions.md
   ```

   The chat shows only the order. Tasks on one line can be built at the same time:

   ```
   1. 01 Share a list by link
   2. 02 Invite by name (after 01)  |  03 Read-only members (after 01)
   ```

4. **Approve.** "Yes, build it with Orca workers." Every task gets a worker in its own worktree, and a reviewer once its checks pass. A task that needs another starts from that one's branch.
5. **Watch or steer, if you like.** Open a worker in Orca, or tell the planning chat: "stop 03", "02 should also work on the TV". A worker's question comes to the planning chat.
6. **Merge.** The branches are combined, the full checks run once, and the chat names the branch. Pushing and merging are yours.

To continue another day, say "continue the plan in scratch/shared-lists". Without Orca the tasks are built one after another.

## The factory

A request is built in the background, in its own git worktree, by a few agents that each have one job.

### Agents

| | Agent | Job |
|---|---|---|
| <img src="factory/docs/agents/dispatcher.svg" width="40" alt=""> | **Dispatcher** | The one I talk to. Turns my request into a short spec, picks the recipe, and answers when I ask or change something |
| <img src="factory/docs/agents/planner.svg" width="40" alt=""> | **Planner** | Reads the code and splits the spec into tasks |
| <img src="factory/docs/agents/explorer.svg" width="40" alt=""> | **Explorer** | Answers one question about the code, such as what causes a bug |
| <img src="factory/docs/agents/builder.svg" width="40" alt=""> | **Builder** | Writes the code, one task at a time. The only one that changes it |
| <img src="factory/docs/agents/reviewer.svg" width="40" alt=""> | **Reviewer** | Compares the result with the spec, without having seen the work being done |
| <img src="factory/docs/agents/verifier.svg" width="40" alt=""> | **Verifier** | Opens the running app and tries the change, if it can be seen there |

Their instructions are in [factory/agents](factory/agents).

### Recipes

The Dispatcher picks one:

- **quick**: a Builder makes the change and the project's checks run. For small things.
- **bugfix**: an Explorer finds the cause, a Builder writes a failing test and then the fix, and a Reviewer checks that behaviour. For something that worked, or should work, and doesn't.
- **feature**: a Planner splits the work into tasks, a fresh Builder does each, then a Reviewer and a Builder go back and forth until nothing blocking is left.

Each way the result is a pull request. If lazyass gets stuck after writing code, it is a draft. The design is in [factory/docs/spec.md](factory/docs/spec.md), and what isn't built yet in [factory/docs/ideas.md](factory/docs/ideas.md).

### Connect a project

In a Claude session in the project, say "connect this project to the factory". The `factory-setup` skill works out the settings, tries them in a fresh copy and writes `lazyass.toml` to the project's root:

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

### Commands

```sh
lazyass start --name sort-by-rating --project my-app add sorting by rating
lazyass start --recipe feature add a settings page   # choose the recipe yourself
lazyass status
lazyass status sort-by-rating --wait
lazyass steer sort-by-rating --wait use stars instead   # a change, an answer or a question
lazyass pause sort-by-rating                            # after this task; --now stops at once
lazyass resume sort-by-rating                           # also after a crash, reboot or failed handover
lazyass cancel sort-by-rating
lazyass clean                                          # remove the worktrees of merged features
lazyass map                                            # how far the feature map is behind the code
lazyass map check home.md                              # compare the map with the running app
```

A message is read between two steps. If lazyass has a question, the status is `waiting for an answer` and `steer` answers it. At a Claude usage limit it waits and continues by itself.

`--project` is a path or the name of a folder next to lazyass. `-` as the request reads it from stdin.

`lazyass status <name>` also shows what the agents used: their number, their own working time without waiting, and the cost at API prices. With a Claude subscription you pay nothing extra.

A finished feature keeps its worktree until you run `lazyass clean`. It asks `gh` which pull requests are merged, and removes those features' worktrees and local branches. Their status and log stay. It leaves a feature alone, and says why, if it has commits or files that are not in the merged pull request, or a copied file (such as `.env`) that differs from the project's own. Other git-ignored files, such as `node_modules` or notes you put there, are removed without a warning.

State lives in `~/.lazyass` (`LAZYASS_HOME`): worktrees, status and a log per feature.

### Checking in the app

For `feature` and `bugfix`, lazyass can also try the change in the running app, with made-up data. The `factory-map` skill sets it up; [factory/docs/app-checks.md](factory/docs/app-checks.md) has the details and the limits of its protection.

### Safety

Agents get an allowlist, and nothing is pushed if a commit touches off-limits, git-ignored or copied files. This prevents accidents; it is not a sandbox, because `setup` and `check` run code the Builder wrote.

Copied files are never committed. In `copy` and `offLimits`, a pattern without `/` matches at any depth.

The request, your later messages, chat context and feature state stay on your machine. Only code commits are pushed. The pull request text quotes the spec's goal and assumptions, the task titles or the cause of a bug, the review findings, the Builders' notes and what the Verifier tried.

## License

[MIT](LICENSE)
