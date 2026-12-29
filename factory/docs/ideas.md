# Ideas

**Nothing on this page is built.** What exists is in [spec.md](spec.md).

## Recipes

- **design:** a Designer makes 2 or 3 mockups, the user picks one, then Builder and Reviewer in a loop, with a visual checklist at phone and desktop widths.
- **architecture:** several Explorers, competing proposals, the user approves one, then Planner, Builder and Reviewer with a structure checklist and up to 10 rounds.
- **The Designer** is a new agent for design and architecture. It makes the mockups and proposals, at level `strong`, or `max` for architecture.

## Other vendors

Another vendor needs one more adapter. It has to enforce the same [permissions](spec.md#permissions), or the factory must not use it.

### Tasks of lets-plan, built with Copilot

The factory takes a task that [lets-plan](../../skills/lets-plan/SKILL.md) wrote as its request, and runs its agents with GitHub Copilot CLI.

Can Copilot block secret files and `git push`? By its documentation, read in December 2026 and **not tried**:

- **`git push`: yes.** `--deny-tool='shell(git push)'`, and [deny rules win over allow rules](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/allowing-tools).
- **Secret files: partly.** The [CLI reference](https://docs.github.com/en/copilot/reference/cli-command-reference) has `read(.env)` as a permission pattern. It says of `write` rules that they don't support globs yet, and doesn't say how `read` rules match. Patterns such as `backups/**` may have to be listed file by file.
- **Reading through the shell: open.** Read-only shell commands are generally allowed without asking. The pages don't say whether `read(.env)` also stops `cat .env`.
- **A `preToolUse` hook** can refuse any tool call, reads included, with rules of our own. An error in the hook refuses the call, but [a timeout lets it through](https://docs.github.com/en/copilot/reference/hooks-reference) to the normal permissions.
- **Content exclusion** is for Business and Enterprise plans, and [is not a security boundary](https://docs.github.com/en/copilot/concepts/context/content-exclusion).

First step: try to read a fake `.env` with every tool, the shell included, and to push to a local test remote. If the shell can't be limited to the allowed commands, don't build it.

## Away from the laptop

- **Running remotely.** A Dispatcher on an always-on machine, and the work on a stronger one that is woken when needed, in a sandbox. Open: that machine's access to GitHub and to deployment accounts.
- **Moving a feature between machines.** The state is only on the machine that started it, and must not go to GitHub. It needs another way to be shared.
- **A phone front end** to request and steer features.

## A caretaker agent

It does chores without being asked. The first one: run the full check of the feature maps from time to time, and open a pull request only if something is wrong.

## Not planned

- **Merging or deploying automatically.** Nothing ships without the user.
- **Improvising a chain of agents per request.** A fixed recipe can be tested and tuned. A chain that keeps proving useful becomes a recipe.
- **An agent loop of our own.** Existing coding agents already have one, and their makers maintain it.
