# lazyass

My workflow for building software with AI agents. It has two parts:

- **[Skills](skills/README.md)** I use in my agent sessions, such as planning work together before anything is built.
- **[A factory](factory/README.md)**, the `lazyass` command, that builds one request in the background and opens a pull request.

| The work | What I say | What happens |
|---|---|---|
| Small and clear | "tell the factory to ..." | [The factory](factory/README.md) builds it by itself |
| Big, or not decided yet | "let's plan the work for ..." | [We plan it together](skills/README.md#plan-together-build-in-orca), then agents build the tasks side by side in Orca |

## Setup

Each part is installed on its own:

- [Install the skills](skills/README.md#setup), to plan work together
- [Install the factory](factory/README.md#setup), to have requests built in the background. This includes its skills

## License

[MIT](LICENSE)
