# Configuration

## Requirements

- Node.js 20 or later
- An MCP client that supports stdio servers, such as Claude Code

## Install and build

```bash
npm install
npm run build        # compiles src/ to dist/
```

## Register with Claude Code

```bash
claude mcp add --scope user arqui -- node /absolute/path/to/arqui/dist/index.js
```

- `--scope user` makes arqui available in every project. Leave it out to register it only for the current one.
- Use the **absolute** path to `dist/index.js`. Claude Code starts the server from your project's directory,
  not from arqui's.
- Running the built file with `node` avoids `npx`/`tsx` path problems on Windows.

Check it with `claude mcp list` (it should say `✔ Connected`). Remove it with
`claude mcp remove --scope user arqui`.

> **After every `npm run build`, reconnect the server** (`/mcp` in Claude Code). A running server keeps the
> code, and the page, that it started with.

## Environment variables

| Variable | Default | Effect |
|---|---|---|
| `ARQUI_TIMEOUT_MS` | *(unset: no timeout)* | Give up waiting for the developer after this many milliseconds (outcome `timeout`). Applies to each wait |
| `ARQUI_NO_OPEN` | *(unset)* | Don't open the browser. The URL still appears in the first progress message. Useful on headless machines and in tests |
| `ARQUI_IDLE_SHUTDOWN_MS` | `30000` | How long the HTTP server stays up after the last open decision settles |
| `ARQUI_EDITOR` | *(detected, else `vscode`)* | The editor that clickable references open: `zed`, `vscode`, `cursor`, `windsurf`, `vscodium`, `idea`, `webstorm`, `pycharm`, `phpstorm`, `goland`, `rider`. Detection only works when Claude Code runs in an editor's terminal. The page's **Open in** picker overrides it until the MCP server restarts |
| `ARQUI_PROJECT_ROOT` | *(the directory arqui was started in)* | The project whose tree and current files the deep dive shows. Claude Code starts arqui in your session's folder, so you rarely need this |
| `ARQUI_UI_LIVE` | *(unset)* | Re-read `ui/` files on every request instead of once at startup. Set automatically by `npm run preview` |

To pass one through Claude Code:

```bash
claude mcp add --scope user arqui -e ARQUI_TIMEOUT_MS=900000 -- node /absolute/path/to/arqui/dist/index.js
```

## Timings

| What | Value |
|---|---|
| Progress heartbeat while the agent waits | every 15 s |
| Page status poll | every 2 s |
| An open decision with no activity and no waiting agent is dropped | after 2 h |
| A settled decision stays viewable | 10 min |
| HTTP server shutdown when idle | 30 s (configurable) |

## No timeout by default: the trade-off

Discussions can take a while, so arqui waits as long as the developer needs. That means:

- The agent's turn is blocked until the developer acts. **Esc** in Claude Code cancels cleanly (outcome
  `aborted`).
- A forgotten tab keeps the agent waiting. Use **Not now** or **Stop task**, press Esc, or set
  `ARQUI_TIMEOUT_MS`.
- If the client has its own limit on tool calls and it fires, the call ends as `aborted`.
