# lazyass

Three parts. The first two don't depend on each other. Read the file of the part you work on:

- [skills/AGENTS.md](skills/AGENTS.md): Markdown that agents in a chat follow
- [factory/AGENTS.md](factory/AGENTS.md): the `lazyass` command, with its glossary, commands and rules
- `app/`: the page that `lazyass app` shows. It uses the factory, never the other way, and follows the factory's rules, except that it has packages: `bun install --cwd app`

The code lives in `factory/` and `app/`. Its config and the tests of both live in `factory/`, so `bun run check` there covers `app/` too. This repo is public: no personal data, and nothing from the user's own projects.
