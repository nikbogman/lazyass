# lazyass

A workflow for building software with AI agents. It has two parts: skills for agent sessions, and a factory that works in the background.

## Skills

Instructions that an agent session follows when the work calls for them. Each one does a different job:

- [lets-plan](skills/lets-plan/SKILL.md): plans bigger work with you and splits it into tasks for agents
- [factory](skills/factory/SKILL.md): hands a request to the factory, and steers it
- [factory-setup](skills/factory-setup/SKILL.md): connects a project to the factory
- [factory-map](skills/factory-map/SKILL.md): describes an app's screens, so that the factory can try changes in it

[Setup and more about the skills](skills/README.md)

## Factory

For work that is small and clear. The `lazyass` command takes one request, has a few agents build, check and review it in the background, and opens a pull request. Use it from the terminal, or through its skills.

- [Agents](factory/README.md#agents) and [recipes](factory/README.md#recipes)
- [Setup](factory/README.md#setup)
- [Connect a project](factory/README.md#connect-a-project)
- [Commands](factory/README.md#commands)

## License

[MIT](LICENSE)
