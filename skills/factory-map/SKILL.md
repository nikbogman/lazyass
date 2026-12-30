---
name: factory-map
description: Makes or checks a project's feature map, which lazyass uses to try changes in the running app. Use for "make a feature map", "set up app checks for this project", "is the feature map still right", or when lazyass says a project has no feature map or that screens changed since it was checked.
---

A feature map is a folder in the project that says what each screen does and how to see that it works. lazyass's Verifier knows nothing else about the app. A start script brings the app up with made-up data.

The map is in `.lazyass/map`, or where `map` under `[verify]` in the config says. In a project whose `.lazyass/` is lazyass's own folder, such as one in the home folder, it can't be there: use `docs/features`, and write `map = "docs/features"` in step 4.

If there is no map yet, do "Make it". Otherwise do "Check it".

Work on a branch of its own, in a git worktree if the project folder has other work in it. Never change product code: report to the user what is broken, and never write it into the map as normal.

## Make it

### 1. Learn the app from its code

Find out how it starts, how to sign in, which screens and screen sizes it has, where its data lives, and which other sites the browser loads from. Ask the user only what the code can't tell.

### 2. Write the start script

One command, usually `scripts/verify.<ext>`, that:

- Goes from nothing to a usable app: database, migrations, a test account, a few sample items, including some that are half done.
- Builds **its own database in its own git-ignored folder**, and empties that folder first. It never opens or resets the database the user develops with, and never reaches production.
- Uses only made-up data: no real account, name or password. The test password is written in the map, so it must be good for nothing else.
- Listens on 127.0.0.1 only, on a free port, so that two can run at once.
- Prints `ready http://127.0.0.1:<port>` on a line of its own once a page can be used, within 3 minutes. Then stays in the foreground.
- Sends no email, payment or other real-world effect. If the app would, switch that off, or leave the feature out and say so.

Done when it has run twice, the second run started clean too, and the user's own database file did not change.

### 3. Write the map

`.lazyass/map/README.md`, the index:

- how to sign in, with the test account
- the screens: a name, a size, touch or not, and how it is controlled
- the sample data
- the feature files, one line each
- what can't be tested here, and why

Then one file per feature, starting with the 3 to 5 that matter most:

```
---
covers: src/pages/Search.tsx, src/components/Result*.tsx
checked: 2026-01-31
---
# Search

What it is for, in a sentence or two.

## What it does
- One behaviour per line, as the user sees it.

## Ways to reach it
- Every way, per screen.

## Proof it works
- Do this, then this shows. Include what must still be true after a reload.

## Traps
- What wastes time or misleads.
```

- `covers`: the files whose change can change this screen, with globs if needed. lazyass uses it to notice an outdated map, so leave out files that everything uses.
- `checked`: the day the file was last compared with the running app.
- Name buttons and labels as they are shown or announced. No selectors, tool commands or code details.
- Write what the app should do, also where it does something else.

### 4. Connect it

Add to the end of `.lazyass/config.toml` (an older project may have `lazyass.toml` in its root instead; neither: use the `factory-setup` skill first). `hosts` are the other sites the pages load from, as few as possible:

```toml
# How lazyass tries changes in the running app.
[verify]
start = "bun scripts/verify.ts"
hosts = []
```

### 5. Try it

Run `lazyass map check` in that folder, in the background: an agent follows the map in a real browser, which costs money and takes minutes.

For "Map is wrong", look for yourself in the code, then correct the map. "App is broken" is for the user. Check the corrected files again with `lazyass map check <file.md>`. Done when every file has been tried and no "Map is wrong" is left.

### 6. Hand it over

Show the user what the map covers, what it doesn't, and any bugs found. Offer a pull request.

## Check it

1. `lazyass map` is free. It lists the files whose screens changed since they were last updated.
2. `lazyass map check <file.md> ...` tries those. Without files it tries everything: do that if the user asked whether the map is right.
3. Handle the report as in step 5 above. Look for new screens that no file covers.
4. Set `checked` to today in every file that was compared, also the ones that were right.
5. Offer one pull request with the corrections. If nothing was wrong, say so.

---

The idea of a feature map, and parts of this approach, come from `create-verification-skill` and `maintain-verification-skill` in [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, Lauren Tan).
