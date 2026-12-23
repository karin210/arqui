# reasonBoard

When you ask your coding agent "should we use X or Y?", **reasonBoard** shows its answer as an interactive page in your
browser instead of a wall of text: option cards, pros and cons, a weighted comparison and architecture diagrams.
You discuss the options with the agent right there, click your choice, and the decision goes back to the agent.

It's an MCP server that runs on your machine. It works with projects in any language.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later.

```bash
npx reasonboard setup
```

It finds your coding agents, shows what it would change and asks before changing anything. Letting them use reasonBoard's tools
without asking each time is a separate, optional question. `npx reasonboard uninstall` undoes it all. It covers Claude Code,
Codex, Cursor, OpenCode, Antigravity CLI, Gemini CLI, Cline CLI and Zed. For VS Code and Windsurf, or to do it by hand, see
[Register with other clients](docs/configuration.md#register-with-other-clients).

Then, in a new session of your agent, inside one of your projects:

> I'm not sure whether to keep X or move to Y. What do you think?

The view opens by itself when the answer compares engineering paths. To open one on purpose, ask: "show me the
options in reasonBoard".

## What you get

- **You decide.** The agent's recommendation is shown, never preselected.
- **On record.** Add why you chose it, if you like. The agent develops your reason and documents the decision (an ADR) following your project's conventions, or in `docs/`.
- **Discussion.** Ask questions next to the options. The agent can read your code, revise the options or add new ones.
- **Deep dives.** Open any option in its own tab, with diagrams, data models, code and risks.
- **Your language.** Ask in Spanish and the whole view is in Spanish, buttons included.
- **UI on demand.** Ask for another chart, diagram or table and it's added to the page.
- **Local.** The page is served from `127.0.0.1`, behind a secret token for each decision. See [Security](docs/security.md).

## Known limitations

This is a beta: the tools and settings may still change between versions.

- The view's own buttons and labels are in English and Spanish. In other languages the agent's text is in yours, and
  the rest in English. [Adding a language](docs/languages.md#adding-a-language) takes one file.
- Node.js 20 or later is required, whatever language your project is in.
- The decision record (ADR) is written by your agent, not by reasonBoard: check it like any other change it makes.
- Over plain SSH, or without a desktop, the page doesn't open by itself: see
  [Remote machines](docs/configuration.md#macos-linux-wsl-and-remote-machines).
- On WSL, links to project files don't open an editor on Windows yet.
- On macOS and on a Linux desktop, only the automated tests have run: opening the browser and the editor links haven't been
  checked by hand there yet. If the page doesn't open, the agent has its link.

## Reporting a problem

[Open an issue](https://github.com/karin210/reasonboard/issues) with your operating system, `node -v`, the agent you use and its
version, and what you saw. Leave out the page's link and any private code: issues are public.

## Documentation

- [Overview and all pages](docs/README.md)
- [Configuration](docs/configuration.md): setup options, each client, environment variables
- [The decision view](docs/decision-view.md)
- [Development](docs/development.md): run it from source, tests, preview mode
- [Changelog](CHANGELOG.md)

## License

[ISC](LICENSE)
