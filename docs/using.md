# Using lazyass

Everyday use, by task. For the settings see [Config](config.md), and for the design and its reasons the [spec](../factory/docs/spec.md).

Each request is a **thread**: one piece of work, with a name, a branch `lazyass/<name>` and a copy of the project.

You can do all of this in three ways, on the same work:

- **The command,** as shown here.
- **A chat:** say "tell the factory to ...", "how is the factory doing" or "pause sort-by-rating". The [factory](../skills/factory/SKILL.md) skill runs the command for you.
- **[The page](#the-page)** in your browser.

## Start

```sh
lazyass start add sorting by rating                                          # in the project's folder
lazyass start --name sort-by-rating --project my-app add sorting by rating
```

The request can be in any language. Work starts without asking you first, and its assumptions are in the pull request. lazyass asks only when a wrong guess would be costly.

| Option | Does |
|---|---|
| `--name` | The name of the thread. Without it, the name is made from the first words of the request, or from the date and time if it has no Latin letters |
| `--project` | A path, or the name of a folder next to lazyass. Without it, the current folder's project |
| `--recipe` | [How to handle it](#how-a-request-is-handled), instead of letting the Dispatcher pick |
| `--level` | `standard`, `strong` or `max`: [stronger models](config.md#level) for this thread. It can't be changed later |
| `--from` | [Builds on a thread](#build-on-a-thread-that-isnt-merged) that isn't merged yet |
| `--context` | Background the request needs, apart from the request itself. It can shape the pull request, so no secrets |
| `-` as the request | Reads the request from stdin |

### How a request is handled

The Dispatcher picks one of four recipes:

| Recipe | For | What happens |
|---|---|---|
| **quick** | Small things | A Builder makes the change and the project's checks run. If the work turns out bigger, it continues as a `feature`, unless you chose `quick` yourself |
| **bugfix** | Something that worked, or should work, and doesn't | An Explorer finds the cause, a Builder writes a failing test and then the fix, and a Reviewer checks that behaviour |
| **cleanup** | What is unused | An Explorer lists what to remove, a Builder adds missing tests and then removes it, and a Reviewer checks that behaviour didn't change |
| **feature** | Everything else | A Planner splits the work into tasks, a fresh Builder does each, then a Reviewer and a Builder go back and forth until nothing blocking is left |

For `feature` and `bugfix`, lazyass can also [try the change in the running app](config.md#checking-in-the-app).

If `main` has moved in a way that matters by the end, lazyass merges it into the branch and runs `setup` and the checks again. The pull request says so.

### More than three at once

At most 3 threads run at a time, across all projects, unless you [set another number](config.md#your-own-settings). Another one is `queued` and starts by itself, first come, first served. After a reboot, `lazyass status` gets the queued ones waiting again.

## Follow

```sh
lazyass status                         # all threads
lazyass status sort-by-rating          # one, with details
lazyass status sort-by-rating --wait   # returns when its run ends
```

The details of a thread show:

- **Now:** what its agent does at this moment, and for how long.
- **A question,** if it has one, with the answers to pick from.
- **Used:** how many agents ran, their working time and the cost at API prices. With a Claude subscription you pay nothing extra. An agent that was stopped is not in the cost.
- **Overlap:** another unfinished thread of the project that touches the same files. It is only a warning. Better run them one after the other: pause one until the other is merged.

At a Claude usage limit a thread waits and continues by itself.

## Answer, ask or change

```sh
lazyass steer sort-by-rating --wait use stars instead
```

Write what you want to say; the Dispatcher works out whether it is an answer, a question or a change. `--wait` prints the reply. A message is read at once, while the work goes on:

- **A question** is answered, and nothing else changes.
- **A change** is made when the current task ends. If it makes that task pointless, the task is stopped and its unfinished work is thrown away; finished tasks stay. The reply says which.
- **An answer** to a question of lazyass can be one of those it offers, or your own words. It goes on working while it `has a question`; without an answer by the end of the current task, it is `waiting for an answer`.
- **A paused thread** answers too, and stays paused. A change is built after `resume`.

**Finished or stuck work** takes messages as well, until its pull request is merged or closed. A change goes into the same branch and pull request. After that, a change is a new request. [The exact rules](../factory/docs/spec.md#changing-finished-or-stuck-work).

## Pause, resume, cancel

```sh
lazyass pause sort-by-rating         # after the current task; --now stops at once
lazyass resume sort-by-rating
lazyass cancel sort-by-rating
```

- **`resume`** also continues a thread after a crash or a reboot, and one that is stuck with `Handover failed` or `lazyass failed`. It may have to queue.
- **`cancel`** stops at once, commits unfinished work to the branch, closes an open pull request and removes the thread's copy of the project. The branch stays.

If you edit the code of a paused thread yourself, know that a change which makes its unfinished task pointless throws your edits away too.

## When it gets stuck

The status says why. Work that was already written becomes a draft pull request, if GitHub allows drafts for the project. Tell it how to go on with `steer`, or `resume` it once an outside problem is fixed.

## Update from main

Nothing watches `main` after a thread is finished. If its pull request is still open and `main` has moved:

```sh
lazyass update sort-by-rating
```

It merges `main` in when that matters, pushes without force and brings the text of the pull request up to date. Otherwise it changes nothing and says why. [When it matters](../factory/docs/spec.md#updating-from-main).

## Build on a thread that isn't merged

```sh
lazyass start --from sort-by-rating add a star filter
```

The new thread starts from the other's branch. Its pull request shows only its own work and goes to that branch, or to `main` once the other is merged. Merge the other one first. [The exact rules](../factory/docs/spec.md#building-on-another-feature).

## Clean up

```sh
lazyass clean
```

A finished thread keeps its copy of the project until you run this. It asks `gh` which pull requests are merged, and removes the copies and local branches of those threads. Their status and log stay.

It leaves a thread alone, and says why, if it still runs, or has commits or files that are not in the merged pull request, or a copied file (such as `.env`) that differs from the project's own. Other git-ignored files, such as `node_modules` or notes you put there, are removed without a warning.

## The page

```sh
lazyass app              # Ctrl+C stops the page. Threads go on without it
lazyass app --port 8701  # if another program uses 8700
```

Here you start, follow, answer, pause and cancel threads. Each has a title that the Dispatcher writes, in the language of your request. A question comes with answers to tap.

- **Projects:** it shows those that have a config and whose folder is next to that of lazyass, and those of threads you started anywhere else.
- **Who can open it:** only this computer, unless you [say otherwise](#the-page-on-your-other-devices), and only a browser that was let in. `lazyass app` does that with a link that works once, within 10 minutes. On Linux and macOS it also prints such a link, for when no page opens: some browsers can't read the file that leads to it, in `~/.lazyass/tickets`.
- **Another browser, or after a restart:** run `lazyass app` again. A page that already runs is opened, not started twice. Tabs that are still open then go on, with what you typed in them.
- **Programs** use the API with the key in `~/.lazyass/key`, which only you can read. To change the key, stop the page, delete that file and start it again.
- **After `git pull`,** run `bun install --cwd path/to/lazyass/app` and restart the page.

### The page on your other devices

Put a proxy with https in front of it, such as `tailscale serve`, and tell lazyass the address that browsers open:

```sh
lazyass app --public https://lazyass.example.com
lazyass app --public https://lazyass.example.com --listen 0.0.0.0  # the proxy is on another machine or outside the container
```

- **No browser opens.** It prints a link that lets one browser in, once, within 10 minutes. For the next device, run the same command again while the page runs.
- **A device stays logged in,** also after a restart, until you change the key.
- **Whoever gets in can start agents as you,** so let only your own devices reach that address.
- **With `--listen`,** everything on that network can reach the port. They still need the key, but what the proxy sends there is not encrypted: use it only on a network you trust.

## What leaves your machine

Your request, your later messages, chat context and the state of a thread stay on your machine, in `~/.lazyass`. Only code commits are pushed. Copied files, such as `.env`, are never committed.

The pull request has the title of the work. Its text quotes the spec's goal and assumptions, the task titles, the cause of a bug or what a cleanup listed, the review findings, the Builders' notes and what the Verifier tried. With `--from`, it also names the thread it builds on.

[What agents may do](../factory/docs/spec.md#permissions).
