# Skills

Markdown that agents in a chat follow. One folder per skill, with its instructions in `SKILL.md`.

- `lazyass install` links every folder here into Claude Code, so an edit in the installed copy is live at once, in every session.
- `description` in the frontmatter decides when a skill is used: name the words a user says.
- The factory skills only call the `lazyass` command. When a command changes, change them too.
- `lets-plan` must work without the factory.
- Scripts are checked and tested with the factory's code: run `bun run check` and `bun run test` in `factory/`.
