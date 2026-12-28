# Skills

Instructions that an agent session follows when the work calls for them.

| Skill | Example request | What it does |
|---|---|---|
| [lets-plan](lets-plan/SKILL.md) | "let's plan the work for ..." | Discusses the work with you, records the decisions, splits it into tasks and has them built |
| [factory](factory/SKILL.md) | "tell the factory to ..." | Hands a request to the factory, and steers it |
| [factory-setup](factory-setup/SKILL.md) | "connect this project to the factory" | Writes the project's config and tries it |
| [factory-map](factory-map/SKILL.md) | "make a feature map" | Describes the app's screens, so that the factory can try changes in the running app |

## Setup

`lets-plan` works on its own. You need git, Node and a coding agent such as `claude`:

```sh
npx skills add nikbogman/lazyass --skill lets-plan --global
```

It uses `grilling`, `domain-modeling` and `writing-for-agents` from [Matt Pocock's skills](https://github.com/mattpocock/skills). In Claude Code: `/plugin install mattpocock-skills@claude-plugins-official`.

The other three need [the factory](../factory/README.md#setup). Its setup installs all four, so then skip the command above.

## How lets-plan works

In a chat in the project:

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

4. **Approve.** "Yes, build it." Every task gets an agent, its worker, in its own git worktree, and a reviewer once its checks pass. A task that needs another starts from that one's branch.
5. **Watch or steer, if you like.** Tell the planning chat: "stop 03", "02 should also work on the TV". A worker's question comes to the planning chat.
6. **Merge.** The branches are combined, the full checks run once, and the chat names the branch. Pushing and merging are yours.

To continue another day, say "continue the plan in scratch/shared-lists".

### What builds the tasks

`lets-plan` uses what your session has: a tool that runs agents side by side, or else the agent's own subagents. With neither, it does the tasks one after another.

[Orca](https://github.com/stablyai/orca) is an example of such a tool. It shows every worker next to the planning chat, so you can open one and watch or steer it. Once per machine, install its skill, and once per project, add the project:

```sh
orca skills install --skill orchestration
orca repo add --path path/to/my-app
```

Then start the planning chat in Orca, and approve with "yes, build it with Orca workers".
