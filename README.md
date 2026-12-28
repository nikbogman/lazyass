# lazyass

A workflow for building software with AI agents. It has two parts, and each works without the other.

## Skills

For work that is big or not decided yet. `lets-plan` discusses it with you, records the decisions and splits it into tasks. After your approval, agents build the tasks side by side in Orca.

- [How planning works](skills/README.md#plan-together-build-in-orca)
- [Setup](skills/README.md#setup)
- [All skills](skills/README.md)

## Factory

For work that is small and clear. The `lazyass` command takes one request, has a few agents build, check and review it in the background, and opens a pull request. It comes with skills to use it from an agent session.

- [Agents](factory/README.md#agents) and [recipes](factory/README.md#recipes)
- [Setup](factory/README.md#setup)
- [Connect a project](factory/README.md#connect-a-project)
- [Commands](factory/README.md#commands)

## License

[MIT](LICENSE)
