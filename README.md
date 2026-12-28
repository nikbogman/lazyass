# lazyass

My workflow for building software with AI agents. It has two parts:

- **[Skills](skills/README.md)** I use in my agent sessions, such as planning work together before anything is built.
- **[A factory](factory/README.md)**, the `lazyass` command, that builds one request in the background and opens a pull request.

| The work | What I say | What happens |
|---|---|---|
| Small and clear | "tell the factory to ..." | [The factory](factory/README.md) builds it by itself |
| Big, or not decided yet | "let's plan the work for ..." | [We plan it together](skills/README.md#plan-together-build-in-orca), then agents build the tasks side by side in Orca |

## Setup

You need git, Bun 1.5+ and `claude`, logged in. The factory also needs `gh`, logged in.

```sh
git clone https://github.com/nikbogman/lazyass.git
cd lazyass/factory
bun link
lazyass install   # links the skills into Claude Code
```

Then, for each project the factory should work on, open a Claude session there and say "connect this project to the factory".

Planning together needs a few more skills: see [Skills](skills/README.md).

## License

[MIT](LICENSE)
