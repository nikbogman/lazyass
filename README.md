# lazyass

Coding agents such as Claude Code can write most of a change, but someone still has to explain the work, split it up, check the result and ask for fixes. lazyass takes over much of that routine, so that you mostly decide what to build and what to merge.

It has two parts:

- **Skills** teach the agent you chat with a way of working, such as planning a big change before writing code.
- **The factory** is a command-line program that runs agents without a chat. You give it a request, and later you get a pull request.

You stay in the conversation with a skill. The factory works in the background, and you can do something else.

## Skills

A skill is a Markdown file with instructions for one kind of work. The agent loads it by itself when your message fits, so there is nothing to start.

| Skill | What it adds to a chat |
|---|---|
| [lets-plan](skills/lets-plan/SKILL.md) | Plans bigger work with you: asks questions, records the decisions, and splits the work into tasks that agents can build |
| [factory](skills/factory/SKILL.md) | Passes a request on to the factory, and tells you how it is going |
| [factory-setup](skills/factory-setup/SKILL.md) | Prepares a project for the factory |
| [factory-map](skills/factory-map/SKILL.md) | Describes the screens of a project's app, so that the factory can try changes in it |

`lets-plan` works without the factory. The other three are a way to use the factory from a chat.

**[Install and use the skills](skills/README.md)**

## The factory

The factory is the `lazyass` command. It is made for small, clear requests:

```sh
lazyass start --project my-app add sorting by rating
```

1. An agent turns the request into a short spec and decides how to handle it: as a small change, a bug fix or a feature.
2. Other agents write the code in a separate copy of the project, so your own files stay as they are.
3. The project's own checks, such as its tests, run on the result. Bug fixes and features are also reviewed by an agent that did not write the code. What fails is fixed and checked again.
4. The factory opens a pull request on GitHub. Merging is up to you.

Meanwhile you can ask for the status, change the request, pause or cancel. If the factory gets stuck, it says why.

**[Install and use the factory](factory/README.md)**

## License

[MIT](LICENSE)
