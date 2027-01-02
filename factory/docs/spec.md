# The factory: spec

What the factory does now, and why. What isn't built is in [ideas.md](ideas.md). Setup, config and command examples are in the [README](../README.md), and the words used here in the [glossary](../AGENTS.md#glossary).

The problem: steering a coding agent through planning, review and fixes by hand depends on remembering each step, and one long chat gets worse as it fills up. The factory takes one request, works outside the chat, and ends with a pull request.

## Principles

- **Vendor-neutral core.** Agents and recipes are Markdown, and the runner is a plain program. Only the adapter for Claude Code exists.
- **State lives in files, not in a chat.** Any session on the machine can continue a feature. The files stay out of git, because requests and chat context may be private.
- **Fixed recipes, not improvised chains.** A fixed chain can be tested and tuned.
- **Agents pass files, not conversations.** Each agent run starts with fresh context. The code checks the format of each file and works from its own copy, so a later agent can't change an accepted spec or plan.

## Agents

| Agent | Job | Writes | Level | Effort |
|---|---|---|---|---|
| **Dispatcher** | Writes the spec, picks the recipe, handles later messages | Spec, replies | strong | high |
| **Planner** | Checks the spec against the code, splits it into tasks and names the files the work [depends on](#updating-from-main) | Plan | strong | medium |
| **Explorer** | Finds the cause of a bug, or lists what a cleanup can remove | Cause, or the list | standard | medium |
| **Builder** | Does one task or fix, runs the checks, commits | Code, progress; on `quick`, a report that the work is [too big](#recipes) | standard, `strong` for retries, review fixes and [updating from main](#updating-from-main) | medium |
| **Reviewer** | Compares the diff with the spec, using a checklist | Findings | strong | high |
| **Verifier** | Tries the change in the running app | Findings, screenshots | standard | medium |
| **Mapper** | Compares the feature map with the app, for `lazyass map check` | A report | standard | medium |

- **Agent files name a level, never a model**, so that changing vendor or model doesn't touch them. For Claude, `standard` is Sonnet, `strong` is Opus and `max` is Fable. No agent file names `max`; it is used only when chosen.
- **A level can be chosen,** with `start --level` for one feature or `level` in `.lazyass/config.toml` for a project. The table has the usual levels. The chosen one is a minimum: an agent that needs a higher one keeps it, so `standard` never weakens an agent. `--level` wins over the project's `level`, also when it is lower. With neither, each agent has its usual level. The level of a feature that has started can't be changed.
- **Only the Builder changes code.** The others may write only their own file; the Mapper writes none.
- **The Dispatcher runs separately from the session you type in.** That session only passes messages, word for word, so the intent isn't lost in a retelling.
- **The Reviewer and the Verifier can't read the Builders' progress notes.** They judge the result, not what was said about it.

## Recipes

| Recipe | Chain |
|---|---|
| **quick** | Dispatcher, Builder, checks |
| **bugfix** | Dispatcher, Explorer, a Builder for a failing test, a Builder for the fix, then Reviewer (`behaviour` checklist) and Builder in a loop |
| **cleanup** | Dispatcher, Explorer, a Builder for missing tests, a Builder for the removal, then Reviewer (`cleanup` checklist) and Builder in a loop |
| **feature** | Dispatcher, Planner, a Builder per task, then Reviewer (`spec` checklist) and Builder in a loop |

- The Dispatcher picks the recipe and gives a reason. `--recipe` overrides it.
- Work too big for `feature` is refused, with the reason.
- **Moving up:** a `quick` that turns out too big continues as a `feature`. Its Builder decides, because it is the first to see the code: if the work needs a plan, several separate tasks or a review, it reports that with a short reason and stops. The run goes on by itself, in the same worktree, branch and place in the queue. The goal, scope and "done when" points stay. Work already done is committed and kept, and the Planner is told about it. Attempts start again, and from then on everything that holds for a `feature` holds, the review and the Verifier included. Failed checks alone don't move it up. Only `quick` does this, and never with `--recipe quick`, because the user asked for less.
- **bugfix:** the checks must pass before the test is written and fail with it. Otherwise the test proves nothing. The Explorer can say that no automated test is reasonable; the pull request then gives the reason.
- **cleanup:** only removes unused code, files and dependencies, and needless duplicates. The checks must pass on the untouched code, or unchanged behaviour couldn't be shown. Missing tests are written and committed before anything is removed. What the Explorer is unsure about stays, and the pull request reports it.

## The spec of a feature

- Sections: the user's exact words, recipe, title, goal, out of scope, assumptions, and "done when" points that can be checked.
- **The title** is a short line in the language of the request, for people. The [page](../README.md#the-page) shows it, and it is the title of the pull request; the command, the branch and the API's addresses use the name. A change of direction may change it. If it is missing, longer than 80 characters or not one plain line, the last good one stays, or else the name stands in. That is never a reason to refuse the spec. Without one, a pull request gets its goal as the title.
- An agent's file that is incomplete or in the wrong form is sent back once. The second time the feature is stuck. The Verifier is the exception: the change then counts as not checked.
- The Planner can send the spec back once, if it doesn't match the user's words or the code.
- The Reviewer also sees the user's words, so a tidy spec for the wrong thing is caught.
- Work starts without approval, with its assumptions in the spec and the pull request. The Dispatcher asks first only when a wrong guess would be costly (deleting data, changing a schema, spending money, touching secrets, two really different meanings), or when the request needs a change to something off limits. Each question has a recommended answer.
- **A question offers 2 to 4 answers,** the recommended one first, each with what it leads to and maybe an example. It is saved as plain text, which `status` prints without control characters, and the API reads the answers from that text. If they can't be read, or the answer can't be picked, the question is only text. The user picks one, adds a note, or answers in their own words: the Dispatcher gets those words as any message.
- Waiting for an answer ends the run. The answer starts it again, or [queues](#commands) it, so nothing sits open.

## The loop

- A fresh Builder does each task. After it, the project's checks run. A task gets 3 attempts.
- With `quickCheck`, the Builder runs that on the files it works on, and the full checks at most once, before it finishes. lazyass never runs it, so it changes nothing about the checks or the attempts.
- Then the review. Blocking findings go to a Builder; notes go in the pull request.
- **Done:** the checks pass, a fresh Reviewer finds nothing blocking, and the Verifier, if it runs, finds nothing broken.
- **Stuck:** 3 attempts are used up, 5 rounds are used up, or the same finding is blocking in a third review. Committed work becomes a draft pull request, so it isn't lost. A message can tell it [how to go on](#changing-finished-or-stuck-work).
- **Stuck without a pull request:** nothing was changed, no cause was found, there is nothing to remove, the checks already failed before a bug fix or a cleanup, or an agent touched a forbidden file.
- **`lazyass failed: ...`:** an error in lazyass itself ended the run. The feature is stuck, and `resume` goes on from that step with the work kept. If it fails again, it is stuck again and can be resumed again.
- A Claude usage limit is not a failed attempt. The run waits and repeats the step after the reset, and so does `map check`.
- The limits are in `factory/recipes/*.md`. They are guesses: if most features reach them, the plans are the problem. The log has the model, usage, cost and duration of every agent run.

### Updating from main

A run looks once at `main`, the default branch of `origin`, freshly fetched: after its work is done and before it opens the pull request, in every recipe. Work that is stuck is not updated. Updating only when it matters is an idea from [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT).

Nothing watches `main` after the run has ended. `lazyass update <name>` updates a finished feature whose pull request is open, in the same way, through the [queue](#commands):

- **It changes nothing, and says why,** if no update is needed, the pull request is merged or closed, the worktree is gone, has another branch checked out or uncommitted files, the branch on GitHub has commits the local one lacks, or the feature is neither finished nor stuck only because of a failed update.
- **The pull request** gets the new commits without a force push, and its title and text are brought up to date. One that was a draft because an update failed leaves draft.
- **If it is merged or closed meanwhile,** the update is undone and nothing is pushed.
- **A failed update** leaves an open pull request as it was. The feature is stuck with the reason, and `update` can try again.

Every update, by a run or by `lazyass update`, works like this:

- **When it matters:** merging would conflict, both sides changed the same file, or `main` changed a file that the plan lists under `## Depends on`. A recipe without a Planner uses only the first two. Otherwise a run opens its pull request as before.
- **Merge, not rebase,** so nothing is ever force-pushed. Afterwards the diff for the Reviewer, the commits in the pull request and the check for forbidden files cover only the feature's own work. What `main` itself did to off-limits files doesn't block it.
- **What is checked again:** `setup` and the checks run on the merged code. A clean merge that passes starts no agent. A Builder resolves conflicts, or repairs checks that fail after the merge, with the usual 3 attempts. If a Builder had to change something there is one more review, with fresh rounds, except in `quick`. After a clean merge without changes the app is not checked again, and the pull request says that the check was made before the update.
- **No marked or half-merged commit is pushed.** A resolved merge is one merge commit.
- **Failure:** the branch goes back to the commit before the update and the feature is stuck with the reason. A run then opens its work as a draft pull request without the update. If undoing it fails too, the feature is stuck and `resume` goes on with the update. `cancel` undoes a running update too. A change of direction waits for its end.
- **If `main` can't be fetched,** the handover has failed, and `resume` looks again.

### Changing finished or stuck work

A message to a finished or stuck feature wakes it up, in the same branch, worktree and pull request, until that pull request is merged or closed. The Dispatcher reads it as any other message:

- **An answer** changes nothing: the feature ends exactly as it had before, also when the user drops a change that the Dispatcher asked back about.
- **A question back** waits for the user.
- **A change** goes on from the commits that are there, with fresh attempts and rounds, then the checks, the update from `main` and the handover as always. The pull request gets the new commits and a new text. A bugfix or cleanup continues as a `feature` once there is work on the branch.
- **A message that can't be read, or that is too big,** gets that as its reply, and nothing changes.
- **Draft or ready:** a draft becomes ready when the change succeeds. If the change gets stuck, a ready pull request becomes a draft, and its text starts with the reason. If nothing was pushed, that is a fixed sentence above the old text.
- **Without drafts on GitHub:** some projects have none. Then a pull request stays ready, and the feature says so. If GitHub could not be reached, it says that it may be. For work that gets stuck before it has a pull request, the branch is pushed and none is opened. Either way the feature takes messages.
- **A change to finished work that builds nothing** is stuck, also when it is tried again. Once work of a change was pushed as stuck, putting it back as it was counts as work. Work that was stuck may be done without a new commit, once it passes the checks and reviews.
- **What is refused,** with the reason and before the message is saved: the pull request is merged or closed, or GitHub can't be asked; the worktree is gone, has another branch checked out or uncommitted files; the branch on GitHub has commits the local one lacks; or there are forbidden files on the branch. A cancelled feature is refused too, and so is one that needs `resume`: its handover failed, or lazyass itself did.
- **If the pull request is merged or closed while the change is built,** nothing is pushed and no second one is opened. The feature is stuck and says that it was merged or closed without the change. What was built of it, if anything, stays on the branch. If it is merged while the Dispatcher waits for an answer about the change, `clean` or the answer ends the feature as it was before.

### Building on another feature

`start --from <name>` starts a feature on the work of another feature of the same project that isn't merged yet. The user says so; nothing detects it. The idea is from [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT).

- **What `--from` accepts:** a feature that is running, queued, paused, waiting, stuck, or done with an open pull request.
- **What it refuses:** an unknown feature, one of another project, a cancelled one, one whose pull request is merged or closed, and one without a branch. Nothing is made then.
- **Where it starts:** at once, at the last commit of the other's branch. Uncommitted files are not included. While the other is being updated, it starts at the commit before that update, because the branch may hold conflict markers.
- **Only its own work** is in the Reviewer's diff and in the commit list of the pull request.
- **Before the handover,** the run looks at the other's branch on GitHub instead of `main`, while the other's pull request is open. Once that is merged, also by squash or rebase, it looks at the branch it was merged into: usually `main`. The rules for [when an update matters](#updating-from-main) are the same. After a merge by squash or rebase, the branch is always updated.
- **The pull request** goes to that same branch. While it is the other's branch, the text names that feature and its pull request, and says to merge that one first. The other's branch is never pushed for it.
- **If the other changes later,** by a message or an update, this one gets that through its own handover or `lazyass update`.
- **Failed handover:** if the other has no pull request yet, or a closed one, the feature is stuck with the reason and nothing is pushed. `resume` looks again. It also stops if the other was merged into a branch but the target lacks its work, say into a third feature's branch after that one was merged, and `lazyass update` then refuses. `resume` goes on once git history shows the work there; after a later squash git may not be able to tell. If the feature's own open pull request can't be changed on GitHub, the handover fails too, after the push, and `resume` tries it again.
- **Stuck work** is not updated. Its draft goes to the other's branch, or to `main` once the other is merged, and then says that the diff may also show the other's work.
- **Commits that are not on GitHub yet** are all checked for [forbidden files](#permissions), also those that came from the other.
- **`lazyass update`** uses the same branch. Once the other is merged, it points the open pull request at the new one and brings the text up to date, also if nothing has to be merged.

## The Verifier

Config, the start script, the browser's protection and the upkeep of the map are in [app-checks.md](app-checks.md).

- **When:** on `feature` and `bugfix`, after a clean review, in a project with a `[verify]` table, if the Planner or Explorer says the change can be seen. Never on `quick` or `cleanup`.
- **Something broken by the change** is blocking. A Builder fixes it, then the checks, the review and the Verifier run again, within the same 5 rounds. An app that doesn't start is blocking too.
- **A wrong or incomplete map** about something the change touches is also blocking, and is corrected in the same pull request. The Reviewer blocks a changed screen without a map update.
- **Something already broken, or that can't be tested,** is listed in the pull request and doesn't block.
- **The pull request always says** what was tried, or why the change was not checked.
- **Only made-up data,** and screenshots stay on the machine.
- **`lazyass map check` reports and changes nothing.** The [factory-map](../../skills/factory-map/SKILL.md) skill makes the corrections.

## The live line

A running feature says what it does right now and for how long, on the page and in `status <name>`: "Reading `src/films.ts`", "Changing a file", "Running `bun test`", "Searching the files".

- **It comes from the agent's tool calls,** so it costs no usage. The adapter turns them into its own kinds: reads, searches, changes, runs, browses. `setup` and `check` have a line too.
- **Only fixed words, paths inside the worktree and the project's own `check` and `setup` commands.** Never file contents, other arguments, or the name of an off-limits, copied or git-ignored file. Anything else becomes general words, such as "Reading a file".
- **It is not part of `state.json`:** it changes too often. It is in `live.json` in the feature's folder, written at most once a second, removed when the step ends, and ignored if its run is gone.

## Commands

| Command | Does |
|---|---|
| `start` | Checks that a pull request will be possible (`origin`, `gh` logged in), creates the branch and worktree and starts the run, or queues it. `--from <name>` [builds on another feature](#building-on-another-feature) |
| `status` | One line per feature, or details of one, with [what a running one does now](#the-live-line), the feature it [builds on](#building-on-another-feature) and its chosen level, if any, and the number, time and cost at API prices of its agent runs. Warns when unfinished features [touch the same files](#commands). `--wait` returns when the run ends, also the run of a queued feature |
| `steer` | Passes a message to a feature. The Dispatcher decides whether it is a question, an answer or a change. An answer starts the run again, or queues it, and so does a message to [finished or stuck work](#changing-finished-or-stuck-work) |
| `pause` | Stops after the current task or step. `--now` stops at once. A queued feature is paused at once |
| `resume` | Continues a feature that is paused, whose run was killed, whose handover failed, or in which lazyass itself failed, or queues it. A queued one keeps its position |
| `cancel` | Stops at once, commits unfinished work to the branch, closes an open pull request and removes the worktree. Keeps the branch |
| `update` | [Updates a finished feature from `main`](#updating-from-main) and pushes to its open pull request, or queues it. Says why if it does nothing |
| `clean` | For every finished feature whose pull request is merged: removes the worktree and the local branch, and keeps the status, log and feature state. Skips a feature with a live run, uncommitted files, edited copied files or commits that are not in the pull request. Other git-ignored files go without a warning |
| `run` | Internal: waits for a place, then runs a feature to its end. `start`, `resume`, `steer` and `update` start it in the background, and so does a command that [brings back](#commands) a queued feature |
| `map`, `map check` | Compares the feature map with the code, or with the running app |
| `app` | Opens a page in the browser that does the same as `start`, `status`, `steer`, `pause`, `resume`, `cancel`, `update` and `clean`. [How to use it](../README.md#the-page) |
| `install` | Links the skills into Claude Code |

- **Each run is its own process** and survives the session that started it. A lock allows one run per feature.
- **At most 3 features run** on a machine, across all projects (all under one `LAZYASS_HOME`). The rest are `queued` and start by themselves, first come, first served. The 3 is a guess that has not been measured against usage limits. `map check` doesn't count.
- **The number can be set** with `features = 5` in `config.toml` in `LAZYASS_HOME` (`~/.lazyass`): a whole number of 1 or more. A missing or empty file, or one without `features`, means 3. The file is read each time a place is given out, also by features already queued. Running features carry on; with a lower number, no new one starts until enough have ended.
- **A wrong `config.toml`** (invalid TOML, an unknown key or a wrong value) never falls back to 3. `start`, `resume` and a `steer` that needs a place are refused before they change anything. Queued features keep their position and wait until the file is right; `status` shows what is wrong, and `pause` and `cancel` work.
- **Only a live run holds a place,** also while it sleeps for a usage limit or is still pausing after its task. Done, stuck, paused, a question, cancelled or killed frees it.
- **`start`, `resume`, `update` and `steer` go through the queue,** `steer` only for an answer and for finished or stuck work. A resumed or updated feature joins at the end. `start` still makes the branch and worktree at once, so its errors show at once; no agent, `setup` or check runs while a feature is queued.
- **Each queued feature has a waiting process,** which becomes its run. There is no daemon. If that process is gone, say after a reboot, the next `start`, `status`, `pause`, `resume`, `cancel`, `update` or `clean` brings it back, in the same position and with that command's environment.
- **A message is read at once,** by the Dispatcher next to whatever runs: another agent, `setup` or the checks. Only while the first spec is being written it waits for it. Several are read one after the other, each knowing the ones before. On a queued one they wait until it runs.
  - **An answer** is shown at once and changes nothing.
  - **A change** shows its reply at once and is made between two steps, also before a new attempt and before a feature ends as finished or stuck. The reply ends with when: after the current task, or that it stopped it and dropped its unfinished work. An update from `main` and a handover are finished first.
  - **A change that makes the step pointless** stops it: the agent or command and everything it started ends, and what the unfinished task did is thrown away: its commits, uncommitted and new files and progress notes. Finished tasks and the files that `copy` and `setup` brought stay. A stopped step is no failed attempt. If the task was done before the reply was there, its result counts and the change comes after it. The reply says so while a step runs, and nothing about when between two steps. Once the reply says that it is stopped, nothing that ends for it counts. Killed in the middle, `resume` finishes the drop. The Dispatcher decides, and if it doesn't say so plainly, the step finishes.
  - **A paused feature** is read without a `resume` and without taking a place in the queue. An answer is shown; a change or a question back too, but nothing is built until `resume`, and the feature stays paused. A change that makes the unfinished task pointless drops it then. `resume` or `cancel` in the middle of a reading stops it, and the message is read again by the run.
  - **A question back** shows at once and can be answered while the work goes on. Without an answer, the current task is finished, checks included, and then the feature waits. A `resume` finishes a task that was cut short before it asks. Until the change is made, the agents that judge the work don't see the message that the question was about.
  - **The Dispatcher fails** or reaches a usage limit next to a step: the step goes on. A failure makes the feature stuck once the step is done: a change accepted before stays saved, and the unread messages are read when the feature goes on. `steer`, `status` and the page say so at once. A limit holds only the message, until the run has to wait for it. A pause or a failed handover doesn't wait for it: the message stays unread.
  - A normal pause lets the message be read first. A question stays saved with the message that ended it.
- **A change of direction** gives a new spec. In `feature`, finished tasks stay and the Planner revises the rest. A bugfix whose cause was already found, or a cleanup whose list was made, continues as a `feature`. Attempts and rounds start again.
- **Features don't share files:** each has its own branch and worktree, from the freshly fetched default branch of `origin`, or with `--from` from [the branch of another feature](#building-on-another-feature).
- **Overlapping features get a warning.** `status` compares the features of one project that are running, queued, paused or waiting for an answer: the files their plans list under `## Files`, and those their branches have changed in commits. It names the other feature and the shared files, and suggests pausing one until the other is merged. It is only advice: nothing stops or waits by itself.

## Permissions

- **An allowlist.** Agents can use only the tools and commands named for them; everything else is refused without asking. The Builder can edit its worktree, run the `check` commands, and use `git status`, `log`, `diff`, `add` and `commit`. No other agent has a shell.
- **The quick check.** With `quickCheck`, the Builder may also run that command with arguments of its own. It is refused for off-limits files, copied files and paths outside the worktree, as far as rules on the text of a command can tell: a folder that contains such a file gets through, and a path that only resembles one may be refused too. The rules match the exact text, so on Windows another case, such as `.ENV`, gets through.
- **Never pushing, merging or deploying.** The program pushes the feature's own branch and opens the pull request. Merging and deploying are the user's.
- **Secrets.** Agents can't read or edit off-limits files, copied files or the project's config. Before a push, every commit on the branch is checked for those, for git-ignored files and for feature state. One match and nothing is pushed.
- **A pull request may be public.** The program never puts the output of checks or the user's words in one, and agents are told not to quote them. The first may contain secrets, the second are private.
- The user's own Claude settings and MCP servers are not loaded, so only these rules apply.

This prevents accidents. It is not a sandbox: `setup` and `check` run code the Builder wrote.

## Config

`.lazyass/config.toml` in the project; the keys are in the [README](../README.md#connect-a-project).

- **`.lazyass/` in a project has the config and the feature map,** both committed. In a worktree the feature state is in that folder too: git ignores it there, and a commit that has any of it is never pushed. A start is refused if the map belongs there and git ignores it, by the rules of the commit it starts from: a new file of it would get lost. An update after which such a rule counts is undone; if it had conflicts, that is checked once they are resolved.
- **A feature keeps the config it started with.** Only the map is looked for in `.lazyass/map` too, if the project moved it there meanwhile.
- `lazyass.toml` in the root is from before that, and is read only if there is no `.lazyass/config.toml`. If a project's `.lazyass/` is `~/.lazyass` or `LAZYASS_HOME`, only `lazyass.toml` counts, and its map has to be named and be outside `.lazyass/`. Agents can't read or edit either.
- It is read once, at `start`, so an agent can't widen its own permissions. An edit, also of `level`, affects only new features.
- `quickCheck` is optional: one command for the [Builder](#the-loop). Like the rest it is read once, at `start`.
- `level` (`standard`, `strong` or `max`) is the [minimum level](#agents) for every agent of the project's features, and for the Mapper in `lazyass map check`.
- Unknown keys are refused, so a typo in `offLimits` can't go unnoticed.
- `deploy` is only shown in the pull request.
- Knowledge about the project belongs in its `AGENTS.md`, which the Planner, Explorer and Builder read first.

## Testing

- **One seam: the `lazyass` command with a fake adapter.** Tests run the real command against a temporary git repository. Scripted agents write files and commit, and a stub stands in for `gh`. This is fast, free and repeatable.
- **Test what a user can see:** commits, branches, status output, pull request text. The formats that agents write also have direct tests.
- **The browser server** is tested with an installed browser, and skipped without one.
- **The real Claude CLI** is only checked by hand, because it costs usage. The tests check the arguments it is given.
