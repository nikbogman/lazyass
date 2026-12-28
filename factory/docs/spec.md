# lazyass: product spec

Status: draft, 2026-12-27. Covers the first version in detail and records what comes after it.

Items marked **(assumed)** were filled in while writing and have not been discussed yet.

## Problem Statement

I build features on my personal projects by steering a coding agent through every step: explaining the feature, planning, reviewing, asking for fixes, reviewing again. The quality depends on me remembering to do each step, and one long chat gets worse as it fills with logs and half-changed ideas.

I want to say "add this" from whatever session I'm already in and get back a pull request I would merge. I want to steer when I care, and be left alone when I don't. Different kinds of work need different steps: a colour change should not go through the process an architectural redesign needs.

I also want this when I'm away and my laptop is off, using my homelab. And I don't want to be locked in to one AI vendor.

## Solution

lazyass is a portable toolkit of agents, recipes and one command, installed once per machine.

From any Claude session I say "tell lazyass to add sorting by rating to couch-potato". The session passes on my exact words. A Dispatcher writes a short spec, a Planner turns it into tasks, Builders implement them one at a time, and Reviewers check the result until nothing blocking is left. The work runs outside my chat, in its own branch and folder. I hear about it at four moments only: started, decision needed, stuck, done.

It ends with a pull request. I merge and deploy.

## Glossary

| Term | Meaning |
|---|---|
| **Feature** | One request and everything done for it. Has a short name, a branch and a worktree. Used for all kinds of work, including bug fixes and cleanups. |
| **Recipe** | The fixed chain of agents, loop and stopping conditions for one kind of work. |
| **Agent** | A role: what it reads, what it writes and what it may not do. |
| **Adapter** | The only part that knows how to start a particular vendor's coding agent. |
| **Level** | How capable a model an agent needs: `standard`, `strong` or `max`. The adapter maps levels to models. |
| **Round** | One review and the fixes that follow it. |
| **Blocking finding** | Breaks the spec, causes a bug or fails a check. Anything else is a **note**. |
| **Feature state** | The files describing a feature: request, spec, plan, progress, findings. |

## User Stories

### Asking for work

1. As a developer, I want to ask for a feature from any Claude session, so that my development setup doesn't change.
2. As a developer, I want my exact words passed on, so that my intent isn't lost in a retelling.
3. As a developer, I want relevant context from the chat passed along too, so that "build what we just discussed" works.
4. As a developer, I want to name the project or have it taken from the current folder, so that I can ask from anywhere.
5. As a developer, I want to be asked when the project is unclear, so that work never starts in the wrong one.
6. As a developer, I want to use the same commands from a plain terminal, so that I don't depend on any AI session.

### Choosing the process

7. As a developer, I want a recipe picked for me with a reason, so that I don't have to choose every time.
8. As a developer, I want to override the recipe, so that I can ask for more or less care.
9. As a developer, I want small changes to skip the ceremony, so that they stay fast.
10. As a developer, I want work that turns out bigger than expected to move up to a fuller recipe, so that a wrong first guess doesn't produce poor work.

### Steering

11. As a developer, I want work to start without my approval, with its assumptions written down, so that I'm not a bottleneck.
12. As a developer, I want to change direction midway, so that I can correct course without starting over.
13. As a developer, I want a question about the work to just be answered, so that asking "why?" doesn't change the spec.
14. As a developer, I want to be asked first when a wrong guess would be costly, so that nothing expensive happens silently.
15. As a developer, I want each question to come with a recommended answer, so that replying is quick.
16. As a developer, I want to pause a feature and resume it later, so that I can rethink it or free up my laptop.
17. As a developer, I want to cancel a feature without losing its work, so that I can abandon an idea safely.

### Staying informed

18. As a developer, I want to hear only that work started, needs a decision, is stuck or is done, so that I'm not flooded.
19. As a developer, I want to ask how everything is going and get one line per feature, so that I can catch up quickly.
20. As a developer, I want every message to start with the feature's name, so that I can tell features apart.
21. As a developer, I want a Windows notification when the session that started the work is closed, so that I don't miss a result.
22. As a developer, I want to pick up any feature from any session, so that I'm not tied to the chat where it started.

### Quality

23. As a developer, I want each Builder to start with fresh context, so that quality doesn't fall as work goes on.
24. As a developer, I want the review done by an agent that didn't write the code, so that mistakes aren't waved through.
25. As a developer, I want several rounds of review and fixing, so that I receive work that is already cleaned up.
26. As a developer, I want the loop to stop when nothing blocking is left, so that it doesn't polish forever.
27. As a developer, I want the loop to give up after a fixed number of rounds, so that it doesn't waste usage.
28. As a developer, I want unfinished work kept as a draft pull request, so that it isn't lost.
29. As a developer, I want the spec checked against my original words, so that a tidy spec for the wrong thing is caught.
30. As a developer, I want non-blocking notes listed in the pull request, so that I can decide on them myself.

### Several features at once

31. As a developer, I want several features to run side by side, so that one long task doesn't hold up the rest.
32. As a developer, I want each feature in its own folder and branch, so that they never touch each other's files.
33. As a developer, I want a warning when two features would change the same code, so that I can run them one after the other.
34. As a developer, I want extra features to wait in a queue, so that my laptop stays usable.

### Safety

35. As a developer, I want to be the only one who merges and deploys, so that nothing ships without me.
36. As a developer, I want each project to list what is off limits, so that agents stay away from it.
37. As a developer, I want secrets and git-ignored files kept out of commits, so that they never reach GitHub.

### Setup and upkeep

38. As a developer, I want one install command per machine, so that setup is quick.
39. As a developer, I want `git pull` to update every project at once, so that improvements reach all of them.
40. As a developer, I want to connect a project with one small file, so that adding a project is easy.
41. As a developer, I want models, rounds and usage logged per feature, so that I can tune recipes from real results.
42. As a developer, I want to use a different model for one feature or project, so that I can spend more where it matters.
43. As a developer, I want to add another vendor by writing one adapter, so that I can switch without rewriting recipes.

### Later: working remotely

44. As a developer away from home, I want to request and steer features from my phone, so that I don't need my laptop on.
45. As a developer, I want a feature started on one machine to continue on another, so that switching doesn't lose work.

## Implementation Decisions

### Principles

- **Vendor-neutral core.** Agents, recipes and skills are plain Markdown, and the runner is a plain script. Anything vendor-specific lives in an adapter. Only the Claude Code adapter is built now.
- **State lives in files, not in a chat.** Any session or agent on the machine can continue from them. They sit in a git-ignored folder in the worktree and are never pushed, so requests and chat context don't end up on GitHub. Only code commits and the pull request text do. Continuing on another machine needs a different way to share state, to be designed with the remote part.
- **Fixed recipes, not improvised chains.** A chain that keeps proving useful becomes a recipe.
- **Agents pass files, not conversations.**

### Agents

| Agent | Job | Writes | Level | Claude model, effort |
|---|---|---|---|---|
| **Dispatcher** | Understands the request, picks the recipe, owns the spec, words the messages to me | Spec | strong | Opus, high |
| **Planner** | Reads the code, turns the spec into ordered tasks, challenges the spec | Plan | strong | Opus, high |
| **Builder** | Does one task, runs the checks, commits | Code, progress | standard, then strong | Sonnet, medium, then Opus for fixes |
| **Reviewer** | Compares the diff with the spec, using a checklist | Findings | strong | Opus, high |
| **Verifier** | Opens the running app, tries the change and takes screenshots | Findings, screenshots | standard | Sonnet, medium |
| **Explorer** | Answers one question about the code | Findings | standard | Sonnet, medium |
| **Designer** (later) | Makes mockups or competing proposals | Options | strong, or max for architecture | Opus, high, or Fable |

- **The Builder is the only agent that changes code.**
- **Agent files name a level, never a model.** The level can be overridden per project or per request.
- **The Dispatcher always runs on its own fixed model**, not the model of the session I'm typing in. The session only passes messages, both ways, word for word.
- **A blocking finding moves the Builder up to `strong`** for the fix.
- **The Reviewer is one agent given different checklists:** spec, behaviour, structure or visual.

### Recipes

| Recipe | Chain | Version |
|---|---|---|
| **quick** | Dispatcher (one-line spec), Builder, checks | First |
| **feature** | Dispatcher, Planner, then Builder and Reviewer (spec) in a loop | First |
| **bugfix** | Explorer finds the cause, Builder writes a failing test and then the fix, Reviewer (behaviour) | Built |
| **cleanup** | Explorer lists what to remove, then Builder and Reviewer (behaviour) in a loop. Behaviour must not change. Tests are added first where missing | Next, 1st |
| **design** | Designer offers 2-3 mockups, **I pick one**, then Builder and Reviewer (visual, at phone and desktop widths) in a loop | Next, 2nd |
| **architecture** | Several Explorers, competing proposals, **I approve one**, Planner, then Builder and Reviewer (behaviour, structure) in a loop | Next, 3rd |

- Chores use **quick**, and move up to **feature** when they need real code changes.
- Every recipe starts with the Dispatcher.

### The spec

- A fixed template: my original words, goal, out of scope, assumptions, and "done when" points that can be checked.
- `lazyass run` rejects a spec with missing sections.
- The Planner sends a spec back if it doesn't match my original words or the code.
- The Reviewer also sees my original words.
- When I change direction, the Dispatcher updates the spec and the Planner revises the remaining tasks. The change takes effect before the next task starts.

### The loop

- One Builder per task, each with fresh context, committing as it goes.
- Then a review. Only blocking findings go back to a Builder. Notes go in the pull request.
- **Done:** the checks pass and a fresh Reviewer finds nothing blocking.
- **Stuck:** 5 rounds are used up (10 for architecture), or the same finding is still blocking in a third review. The feature says what is stuck, and the work becomes a draft pull request.
- **quick** has no Reviewer. If its checks still fail after 3 attempts, it is stuck. **(assumed)**
- Hitting a usage limit pauses the feature instead of counting as a failed round. It resumes by itself once the limit resets. A feature I paused only resumes when I say so.

### The Verifier

Built.

- **When:** on `feature` and `bugfix`, after the review is clean, and only if the change can be seen in the app. The Planner decides that for a feature and the Explorer for a bug, with a reason. Never on `quick`.
- **What it does:** starts the app with test data, tries each "done when" point that can be seen, and takes screenshots. It doesn't change code.
- **Something broken** is a blocking finding. It goes back to a Builder, then the checks, a review and the Verifier run again. This counts towards the same 5 rounds.
- **Something it can't test**, such as a video player from another site, doesn't block. The pull request lists it.
- **The pull request always says** "checked in the app", with what was tried, or "not checked, because...".
- **Screenshots stay on my machine**, in the feature's folder. They are never committed or pushed. lazyass shows where they are when the feature is done.
- **Only made-up data:** a test account and sample titles in the worktree's own local database. Never my account, and never production.
- **A feature map per project:** a file in the project listing each feature, how to reach it, on which screens (phone, TV), and what it looks like when it works. `lazyass.toml` names the map and a script that starts the app with test data.
- **Keeping the map true:**
  - A Builder that changes a screen updates its map file in the same pull request. The Reviewer treats a missing or wrong update as blocking.
  - When the app and the map disagree, the Verifier says which is wrong. An outdated map is corrected in the same pull request. Something this change broke is a blocking finding. Something that was already broken is listed in the pull request and doesn't block.
  - Each map file lists the screen files it covers. When a feature is done, lazyass compares them with git, without an agent, and says how many screens changed since the map was last checked.
  - A full check (`lazyass map check`) runs only when I ask for it. It reports and changes nothing. The `factory-map` skill then makes the corrections and offers one pull request, or says that everything matches.
- **A project without a map** is not checked in the app, and the pull request says so.
- **Making the map is lazyass's own skill, `factory-map`.** It uses ideas from pstack's `create-verification-skill` and `maintain-verification-skill` (MIT, credited in the skill), not a copy: those are written for Cursor, and generate a whole skill per project where we need only a map and a start script. The skill:
  1. Finds out from the code how the app starts, how to sign in and which screens there are. It asks me only what the code can't tell.
  2. Writes the start script: from an empty local database to a usable app with a test account and sample data, on its own port, with a way to stop it.
  3. Writes the map: an index, and one short file per feature with its behaviours, every way to reach it, what proves it works, and traps. It starts with the 3 to 5 main features. It names buttons and labels, not browser commands, so it doesn't depend on one tool.
  4. Tries it: starts the app, follows one feature's entry, takes a screenshot, stops the app. A map that was never tried isn't finished.
  5. Run again later, it checks the map against the app. A wrong map is corrected; a broken app is reported, never written into the map as normal.
- couch-potato's first map and start script are made with that skill, as a normal pull request.

- **The browser:** lazyass's own small MCP server drives the installed Edge, Chrome or Chromium, headless and with an empty profile. It reaches only 127.0.0.1 and the hosts listed in `lazyass.toml`. The Verifier has no shell. [app-checks.md](app-checks.md) has the config and what is not protected.

### Where it stops for me

- **Always:** merging and deploying.
- **When a wrong guess would be costly:** deleting data, changing a schema, spending money, touching secrets, or a request with two really different meanings.
- **When a direction is a matter of taste:** the choice in design and architecture.
- Waiting for an answer ends the current step. My answer starts the next one, so nothing sits open. **(assumed)**

This applies to work done through lazyass. Working on a project live with an agent keeps that project's own rules.

### The command

| Command | Does |
|---|---|
| `lazyass start` | Takes a request and starts a feature |
| `lazyass status` | One line per feature, or details for one |
| `lazyass steer` | Passes a message to a feature: a change of direction, an answer or a question. The Dispatcher works out which |
| `lazyass pause` | Finishes the current task, commits it, then waits. `--now` stops immediately, and the unfinished task starts again on resume |
| `lazyass resume` | Continues from the next task, or joins the queue if all places are taken |
| `lazyass cancel` | Stops immediately, closes any open pull request and removes the worktree. Unfinished changes are saved to the branch first, and the branch is kept |
| `lazyass run` | Runs a feature's recipe. Normally started by the others |
| `lazyass install` | Links the skill and agents on this machine **(name assumed)** |

- Written in TypeScript on Bun, working on Windows now and Linux later.
- Features run as separate processes that survive closing the session.
- Only one `lazyass run` can work on a feature at a time. **(assumed)**
- A paused feature gives its place to the next one in the queue.
- Steering a paused feature saves the message and applies it on resume.
- `status` says why a feature isn't moving: paused by me, usage limit, waiting for an answer, or queued.
- A global `factory` skill teaches any session to use these commands.

### What agents may do unattended

- **An allowlist.** Agents can edit files in their own worktree, and run the project's listed commands and everyday git.
- Everything else is refused, including deploys and pushing to `main`. The agent works around it or reports that it is stuck.
- This prevents accidents, but it is not a sandbox: a project's own commands run code the Builder just wrote.

### Several features at once

- A branch and git worktree per feature.
- Up to 3 at once on the laptop. The rest wait in a queue.
- The Planner lists the files it expects to touch. If they overlap heavily with a running feature, the Dispatcher suggests running them one after the other.
- A feature that falls behind `main` is updated and checked again before it is handed over.

Ideas to use from Cursor's pstack (MIT) **(assumed)**:

- A feature that builds on an unfinished one starts from that one's branch instead of `main`.
- When `main` moves, update a feature only if there is a conflict, both changed the same file, or `main` changed something it depends on. Then the checks run again, with one extra review if the feature's own code changed.
- A merged feature's worktree is removed, but never with unsaved work in it.
- A review checklist for what a change could break elsewhere.

### Connecting a project

- One small config file, `lazyass.toml`, with commands for setup, check, preview and deploy, and what is off limits.
- The `factory-setup` skill writes it: it reads the project, asks only what the code can't tell, and tries the result in a fresh copy.
- `setup` prepares a fresh worktree, including files git ignores.
- `deploy` is recorded so the pull request can tell me how to ship. lazyass never runs it.
- General knowledge about a project belongs in its `AGENTS.md`.

### couch-potato, the first project

- **Setup:** install dependencies, and copy in the git-ignored environment files and local players the build needs.
- **Check:** typecheck, tests and build.
- **Preview:** the local development server. There is no hosted preview, and deploying goes straight to production.
- **Off limits:** production deploys, the production database, secrets, database backups.

## Testing Decisions

- **One seam: the `lazyass` command, with a fake adapter.** Tests run the real command against a temporary git repository. The fake adapter plays scripted agents that write files and commit, so tests are fast, free and repeatable.
- **Test what can be seen from outside:** commits, branches, feature state, status output and messages. Not internal functions.
- **What to cover:**
  - quick and feature run from request to handover
  - an incomplete spec is rejected
  - a blocking finding goes back to a Builder at the higher level, and a note doesn't
  - the loop stops when done, at the round limit, and on a repeated finding
  - a change of direction takes effect before the next task
  - two features run side by side without mixing files
  - a fourth feature waits in the queue
  - a feature continues after its process is killed
  - pause and resume continue from the right task, and cancel keeps unfinished work on the branch
  - a command outside the allowlist is refused
- **The Claude adapter** gets one small manual check against the real tool, because it costs usage.
- **Prior art:** none in this repository, which is empty. couch-potato already uses Bun's built-in test runner, so lazyass does too.

### The first version is finished when

I can ask for a real couch-potato feature from any Claude session, leave it alone, and get a pull request I would merge.

## Out of Scope

Planned for later, each with its own spec:

- cleanup, design and architecture recipes, with the Designer
- **Running remotely.** The leaning is a Dispatcher on the always-on machine and the work on the bigger one, woken when needed and sandboxed. Not decided
- Handing a feature over between machines, and the remote agent's GitHub and Cloudflare access
- My own phone front end. I already have an idea for it. Until then the Claude app covers the phone
- Adapters for other vendors
- **A caretaker agent** that does chores by itself, without being asked. Its first chore: check the feature maps from time to time, just in case. It uses the same full check, and opens a pull request only if something is wrong

Not planned:

- Merging or deploying automatically
- Improvising a new chain of agents for each request
- Building an agent loop of our own in place of existing coding agents

## Further Notes

### Open question

1. **Usage.** Three features at once, each with several Opus reviews, may reach subscription limits quickly. Measure before raising any limit.

### Assumptions to check early

- Sonnet with a good plan is good enough for most Builder tasks. The log of rounds and usage will show it.
- 5 rounds is enough. If most features reach the limit, the plans are the problem, not the limit.
