# Checking in the app

How the [factory](../README.md) tries a change in the running app. The `factory-map` skill sets this up.

## Config

Optional, for `feature` and `bugfix`:

```toml
[verify]
start = "bun scripts/verify.ts"
hosts = ["image.tmdb.org"]
```

If the Planner or Explorer says the change can be seen, a clean review is followed by a Verifier that tries it in a headless Edge, Chrome or Chromium (`LAZYASS_BROWSER` picks one). What it finds broken goes back to a Builder. The pull request says what was checked, or why not. Screenshots stay in `~/.lazyass/features/<name>/screenshots`.

`map` is optional, and `.lazyass/map` without it (not for a project in the home folder, where that is lazyass's own folder). It is a folder with `README.md` (how to sign in, the test account, the screens) and one Markdown file per feature. `hosts` are other sites the app may load from.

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
