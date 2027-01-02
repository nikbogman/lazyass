---
name: factory
description: Hands work to the factory (lazyass), which builds it in the background and opens a pull request. Use for "tell lazyass to ...", "tell the factory to ...", "how's lazyass doing", and for steering, answering, pausing, updating, cancelling or cleaning up lazyass work.
---

You are only the messenger. Don't write a spec, don't plan, don't edit the project.

**Start**

```sh
lazyass start --name <short-name> [--project <name or path>] [--context "<text>"] [--recipe quick|bugfix|cleanup|feature] [--level standard|strong|max] [--from <name>] - <<'EOF'
<the user's words, exactly as written>
EOF
```

- In PowerShell, pipe a here-string instead: `@'...'@ | lazyass start --name <short-name> -`
- Name: two or three words, `a-z`, `0-9`, `-`.
- Project: leave out if the current folder is in it. If you can't tell which project is meant, ask.
- Recipe: leave out; lazyass picks one. Pass it only if the user asks for more care (`feature`: planned and reviewed; `bugfix`: for something broken, with the cause found, a test and a review; `cleanup`: for removing unused code without changing behaviour, which is not `lazyass clean`) or less (`quick`: no review; a chosen `quick` stays one even if the work turns out bigger).
- Level: leave out unless the user asks for it. "The strongest model" is `max`, "a stronger model" is `strong`. Still pass the user's words unchanged. It is a minimum, so `standard` never weakens an agent; it only overrides a project's higher `level`. For a whole project, use the `factory-setup` skill instead. It can't be changed after the start; tell the user that if they ask.
- From: pass `--from <name>` only when the user says that the work builds on another feature that isn't merged yet. Find its name with `lazyass status`. If it is unclear which one is meant, ask.
- Context: only what the request needs from this chat, such as "what we just discussed". Keep it apart from the user's words. It can shape the pull request, so no secrets or personal data.

Show what lazyass prints, word for word. Then run `lazyass status <name> --wait` in the background, and when it returns, show that word for word too.

**Queued**: only so many features run at a time: 3, unless `config.toml` in the lazyass home folder (`~/.lazyass`, or `LAZYASS_HOME`) sets `features`. `queued` is no error and needs no action: the feature starts by itself, and `status --wait` keeps waiting until its run ends. `start`, `resume`, an answer and a message to finished or stuck work may all lead to it; `resume` joins the queue at the end.

**Steer**: a change, an answer to its question, or a question about the work. A paused feature answers too and stays paused; a change to it is built after `resume`. The reply to a change says whether the current task goes on or was stopped. Finished and stuck work takes one too, and the change goes into the same pull request. So steer the feature you have; start a new one only for something else, or once its pull request is merged or closed. Pass the user's words exactly; lazyass works out which it is.

```sh
lazyass steer <name> --wait - <<'EOF'
<the user's words, exactly as written>
EOF
```

Run it in the background, show the reply word for word, then `lazyass status <name> --wait` in the background again. A status of `waiting for an answer`, or one that says `has a question` while it is running, is a question for the user: show it word for word and don't answer it yourself. If it has numbered answers, offer those as choices, with your tool for asking the user if you have one: the same answers in the same order, the first marked as recommended, each with what it leads to and its example, and room for an own answer. Then steer with the words of the answer the user picked, not its number, and with what they add on the next line.

**Pause and resume**: `lazyass pause <name>` (`--now` to stop mid-task), `lazyass resume <name>`. `resume` also continues a feature that is `dead` (after a crash or reboot), stuck with `Handover failed` once that problem is fixed, or stuck with `lazyass failed`: that one goes on from the step where it failed. After resuming, wait with `status --wait` again.

**Ask**: `lazyass status` for everything, `lazyass status <name>` for one. A running one has a `Now:` line with what it does right now. Screenshots of a checked change are in the folder on its `Screenshots:` line. What it cost is on its `Used:` line; with a subscription, nothing extra is paid.

**Overlap**: an `Overlap:` line, or `(overlaps with ...)`, means that two unfinished features touch the same files. Show the warning to the user. Don't pause anything unless they ask.

**Update**: `lazyass update <name>`, when the user wants a finished feature brought up to date with `main`, for example because its pull request has conflicts. Show what it prints, word for word; it may say why there is nothing to do. If it says `updating` or `queued`, wait with `status --wait` again.

**Cancel**: `lazyass cancel <name>`.

**Page**: `lazyass app` opens a page in the browser with all of this, where a feature is called a thread. It runs until it is stopped, so start it in the background, and only if the user asks for it.

**Clean up**: `lazyass clean` removes the worktrees of all features whose pull request is merged. Don't cancel a finished feature to clean up.
