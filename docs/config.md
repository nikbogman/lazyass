# Config

There are two files: one in each [project](#a-project), and an optional one with [your own settings](#your-own-settings).

## A project

In a Claude session in the project, say "connect this project to the factory". The [factory-setup](../skills/factory-setup/SKILL.md) skill works out the settings, tries them in a fresh copy and writes `.lazyass/config.toml`:

```toml
check = ["bun test"]
setup = ["bun install"]
copy = [".env"]
offLimits = ["backups/**"]
preview = "bun dev"
deploy = "bun run deploy"
```

| Key | Meaning |
|---|---|
| `check` | Commands that test the code. The only required key |
| `setup` | Commands that prepare a fresh copy of the project |
| `copy` | Git-ignored files the project needs. Agents can't read them |
| `offLimits` | Files that agents must leave alone |
| `preview`, `deploy` | Commands shown in the pull request, never run |
| `quickCheck` | One fast command, such as `"bunx eslint"`, that the Builder may run on just the files it works on, adding their paths at the end. lazyass still runs every `check` after each task |
| `level` | The lowest [level](#level) any agent runs at in this project |
| `[verify]` | [Checking in the app](#checking-in-the-app). A table, so write every other key above it |

- In `copy` and `offLimits`, a pattern without `/` matches at any depth.
- An unknown key is refused, so a typo can't go unnoticed.
- An edit counts for threads started after it.
- The file is committed, so no secrets in it.
- **The older place,** `lazyass.toml` in the project's root, still works if there is no `.lazyass/config.toml`. A project in your home folder always uses it, because `~/.lazyass` is lazyass's own.

### Level

How strong a model the agents get: `standard`, `strong` or `max`. Each agent has its [usual level](../factory/docs/spec.md#agents), so you need this only if you want stronger models. Set it for a project with `level`, or for one thread with `lazyass start --level`.

It is a minimum: an agent that needs a higher level keeps it, so `standard` never weakens one. `--level` wins over the project's `level`, also when it is lower. The project's `level` also counts for `lazyass map check`.

## Your own settings

Optional, in `config.toml` in `~/.lazyass`, or in the folder that `LAZYASS_HOME` names:

```toml
features = 5 # how many threads run at a time: a whole number of 1 or more
```

The key is `features`, an older word for threads. Without it, 3 run at a time. That is a guess, not measured against usage limits. A new number counts the next time a place is given out, also for threads already queued. Lowering it stops no running thread.

While the file is wrong, nothing new starts: `start`, `resume`, an answer and a message to finished or stuck work are refused with the reason, and queued threads wait until it is right.

`LAZYASS_HOME` also holds the state of all threads: their copies of the projects, status and logs.

## Checking in the app

For a `feature` or a `bugfix`, lazyass can try the change in the running app, with made-up data. The [factory-map](../skills/factory-map/SKILL.md) skill sets this up: say "make a feature map" in the project.

```toml
[verify]
start = "bun scripts/verify.ts"
hosts = ["image.tmdb.org"]
```

| Key | Meaning |
|---|---|
| `start` | The command that starts the app. Required in this table |
| `hosts` | Other sites the app may load from |
| `map` | The folder of the feature map, if it isn't `.lazyass/map`. In a project in your home folder it has to be named, because `.lazyass` there is lazyass's own folder |

If the change can be seen, a clean review is followed by a Verifier that tries it in a headless Edge, Chrome or Chromium (`LAZYASS_BROWSER` picks one). What it finds broken goes back to a Builder. The pull request says what was checked, or why not. Screenshots stay in `~/.lazyass/features/<name>/screenshots`.

### The start command

- It runs in the thread's copy of the project and brings the app up from nothing, with made-up data only.
- When the app is usable it prints a line `ready http://127.0.0.1:<port>`, within 3 minutes. No other address is accepted.
- It stays in the foreground. lazyass kills its process tree afterwards.
- What it writes in the copy is thrown away: untracked files are removed and tracked ones reset (git-ignored files stay).

**Protected:** the Verifier has no shell. Its browser has its own empty profile, runs no scripts or file access for the agent, and resolves only `127.0.0.1` and `hosts`, so not the internet, the LAN or `localhost`.

**Not protected:** other services on 127.0.0.1 can be reached by the app's pages, and `start` runs code the Builder may have written, with your rights.

### The feature map

A folder that describes the app's screens: a `README.md` (how to sign in, the test account, the screens) and one Markdown file per feature of the app. Each of those starts with what it describes:

```
---
covers: ui/pages/Home.tsx, ui/components/Card*
checked: 2026-12-27
---
```

`covers` is a comma separated list of paths and globs from the project root (`*` stays in one folder, `**` doesn't). `checked` is when the file was last compared with the app: changing it makes a commit that touches the file.

```sh
lazyass map                 # how far the map is behind the code
lazyass map check home.md   # compares the map with the running app
```

- **`lazyass map`** needs no agent. It lists the map files whose covered files changed since the last commit that touched them. When a thread is done, `lazyass status <name>` counts those on its branch.
- **`lazyass map check`** runs `start` **in your project folder itself**, uncommitted work included, and has an agent compare the map (all of it, or the files named) with the app. It reports and changes nothing; the agent can't read git-ignored files. What `start` writes in your folder stays. Screenshots and logs are in `~/.lazyass/maps`.
