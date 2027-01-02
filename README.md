<img src=".github/logo.svg" alt="A purple factory, half melted and asleep" width="140">

# lazyass

**A background factory for code changes.** Give it a request, get a pull request. Use it from a chat, the terminal or a page in your browser.

Coding agents such as Claude Code can write most of a change, but someone still has to explain the work, split it up, check the result and ask for fixes. lazyass takes over much of that routine, so that you mostly decide what to build and what to merge.

![The page: a list of threads, and one with a question and three answers to pick from](docs/page.png)

## How it works

```sh
lazyass start --project my-app add sorting by rating
```

1. **It plans.** An agent turns the request into a short spec and decides how to handle it: as a small change, a bug fix, a cleanup or a feature.
2. **It builds.** Other agents write the code in a separate copy of the project, so your own files stay as they are.
3. **It checks.** The project's own checks, such as its tests, run on the result. Anything but a small change is also reviewed by an agent that did not write the code. What fails is fixed and checked again.
4. **It opens a pull request** on GitHub. Merging is up to you.

Each request is a **thread**. While it works you can ask it something, change the request, pause or cancel. If it gets stuck, it says why.

## The agents

| | Agent | Job |
|---|---|---|
| <img src="factory/docs/agents/dispatcher.svg" width="40" alt=""> | **Dispatcher** | The one you talk to. Turns your request into a short spec, picks how to handle it, and answers when you ask or change something |
| <img src="factory/docs/agents/planner.svg" width="40" alt=""> | **Planner** | Reads the code and splits the spec into tasks |
| <img src="factory/docs/agents/explorer.svg" width="40" alt=""> | **Explorer** | Answers one question about the code, such as what causes a bug or what can be removed |
| <img src="factory/docs/agents/builder.svg" width="40" alt=""> | **Builder** | Writes the code, one task at a time. The only one that changes it |
| <img src="factory/docs/agents/reviewer.svg" width="40" alt=""> | **Reviewer** | Compares the result with the spec, without having seen the work being done |
| <img src="factory/docs/agents/verifier.svg" width="40" alt=""> | **Verifier** | Opens the running app and tries the change, if it can be seen there |

Their instructions are in [factory/agents/](factory/agents).

## Setup

You need git 2.38+, [Bun](https://bun.sh) 1.5+, and `claude` and `gh`, both logged in.

```sh
git clone https://github.com/nikbogman/lazyass.git
cd lazyass/factory
bun link                   # puts the lazyass command on your PATH
bun install --cwd ../app   # what the page needs
lazyass install            # links the skills into Claude Code
```

lazyass runs from this folder, so keep it. To update, run `git pull`, then the `bun install` line again.

## Your first request

1. **Connect a project.** In a Claude session in the project, say "connect this project to the factory". It works out the settings, tries them and writes [`.lazyass/config.toml`](docs/config.md).
2. **Ask for something small,** in one of three ways:
   - in a chat: "tell the factory to add sorting by rating"
   - in the terminal: `lazyass start add sorting by rating`, in the project's folder
   - on the page: `lazyass app` opens it
3. **Merge the pull request,** or ask for a change first.

Then read [Using lazyass](docs/using.md) for everything else you can do, and [Config](docs/config.md) for all settings.

## Safety

- **Agents get a list of what they may do.** They can't read the files you name as secret, and they never push, merge or deploy. lazyass itself pushes the branch, and only if no commit touches a forbidden file.
- **It is not a sandbox.** The project's checks run code that an agent wrote, with your rights.
- **Your words stay on your machine.** [What a pull request shows](docs/using.md#what-leaves-your-machine).

## Planning bigger work

[lets-plan](skills/lets-plan/README.md) is a separate extra, and works without the factory. It is a skill for the agent you chat with: it asks you questions, records the decisions, and splits the work into tasks that agents can build.

## Working on lazyass

[AGENTS.md](AGENTS.md) has the rules, [the spec](factory/docs/spec.md) the design and its reasons, and [ideas](factory/docs/ideas.md) what isn't built yet.

## License

[MIT](LICENSE)
