---
name: lets-plan
description: Plans work together with the user, from discussion to tasks that agents can build. Use for "let's plan the work for ...", "let's plan ...", "plan this out with me", and to continue or change a plan in scratch/. Not for small changes that can just be made.
---

Change no code until the user has approved the plan (step 4).

**Files hold the detail; the chat holds what the user must decide.** Except for grilling questions, a chat message is at most 5 short lines, with a path for the rest.

Everything goes in `scratch/<slug>/` of the main checkout; the slug is two or three words. If the folder of this plan exists, continue from its files.

```
spec.md            what and why
tasks/01-<slug>.md one file per task, with its report at the end
notes/<topic>.md   long findings, only when there are any
```

If git doesn't ignore `scratch/`, add it to the file that `git rev-parse --git-path info/exclude` names.

## 1. Discuss

Read the code this touches, `AGENTS.md` or `CLAUDE.md`, `GLOSSARY.md` and `docs/adr/` first. Then call the Skill tool twice, for `grilling` and `domain-modeling`. Without them: ask in rounds, only questions whose answers don't depend on each other, each with your recommended answer; look up facts yourself.

- Match the grilling to the work: one round can be enough.
- What a quick experiment can answer, try in a temp folder instead of asking.
- Cover how the work will be tested: the highest place where a test can see the behaviour, preferably one that exists.

Done when no decision is open and the user agrees that you mean the same thing.

## 2. Record

Decisions that outlive this plan go in the project's docs, by the rules of `domain-modeling`: terms in `GLOSSARY.md`; an ADR only for what is hard to reverse, surprising and a real trade-off. If the project keeps them elsewhere, use that place. Often there are none.

Call the Skill tool for `writing-for-agents`: agents read the spec and the tasks. Then write `spec.md`, at most a page:

```
# <title>
## Goal
## Decisions
- <decision>: <why, in a few words>
## Testing
## Out of scope
```

## 3. Slice

Each task is a **vertical slice**: a narrow path through every layer that can be checked by itself, small enough for one fresh agent that sees only the spec, its task file and the code. As few as sensible; one is fine. Work that makes the rest easier comes first. A mechanical change across the whole codebase is done in other steps: add the new form, move the callers in batches, remove the old form.

```
# 01: <title>
Blocked by: none
Touches: src/orders, tests/orders

## What
<the behaviour, and what the agent can't find in the code>

## Done when
- [ ] <something that can be seen or tested>

## Proof
`<the smallest command that shows it>`
```

- `Blocked by`: `none`, or the tasks this one really needs, such as `01, 02`.
- `Touches`: folders or files, separated by commas. Of two tasks that touch the same place, one blocks the other, or they become one task.
- `Proof`: a command that exists, or that the task creates. A manual check only if nothing can run it.

Done when `node <this folder>/check.mjs scratch/<slug>` passes (`bun` works too).

## 4. Approve

Show the order that `check.mjs` printed, the path of the folder, what will build the tasks (step 5), and the one or two choices the user is most likely to disagree with. Ask for one yes to all of it. After feedback, change the files and run `check.mjs` again.

## 5. Build

Give each task to a fresh agent, the worker, in its own git worktree; you only coordinate. Use the first of these that this session has:

1. A tool that runs agents side by side where the user can watch them. In Orca, for example: call the Skill tool for `orchestration`.
2. Your own subagents, each in its own worktree.
3. Neither: do the tasks yourself, one after another, and review each diff as a separate step. Tell the user that no fresh agent reviewed it.

- **Brief:** the absolute paths of `spec.md` and the task file (a worktree doesn't have `scratch/`) and the project's rules, not their contents.
- **Start:** every task whose blockers have passed review, at most 4 at once. It starts from its blocker's branch; with several blockers, from a branch that combines theirs.
- **Models:** a mid-size model builds; the strongest takes hard tasks and retries. The reviewer is a fresh agent, from another model family if there is one. The user's choice comes first.
- **Before review:** the proof, lint, format and type checks pass, and the work is committed.
- **Review:** the diff against the spec and the task. A finding blocks only with proof: a failing command, or the line and the input that breaks it. After a fix, only the fix is reviewed. After 3 rounds, or when the same check fails twice for the same assumed reason, stop and ask the user.
- **Finish:** combine the branches in a new one, run the project's full checks once, and tell the user which branch to merge. Pushing and merging to the main branch are the user's.

The worker ticks the boxes it proved and ends its task file with a report of at most 10 lines. The chat gets one line per task.

```
## Report
Status: done | stuck
Commit: <sha>
Proof: <command and result>
Differs from the plan: <or "nothing">
Open: <or "nothing">
```

---

Based on `to-spec` and `to-tickets` from [mattpocock/skills](https://github.com/mattpocock/skills) (MIT, Matt Pocock), with ideas from [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT, Lauren Tan).
