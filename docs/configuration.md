# Configuration

## Requirements

- Node.js 20 or later
- An MCP client that supports stdio servers, such as Claude Code, OpenCode, Codex or Antigravity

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

## Register with other clients

Always the same command: `node /absolute/path/to/arqui/dist/index.js`.

**OpenCode**, in `opencode.jsonc`:

```jsonc
{
  "mcp": {
    "arqui": { "type": "local", "command": ["node", "/absolute/path/to/arqui/dist/index.js"], "enabled": true }
  }
}
```

**Codex**, in `~/.codex/config.toml`:

```toml
[mcp_servers.arqui]
command = "node"
args = ["/absolute/path/to/arqui/dist/index.js"]
```

Codex ends a tool call after 60 seconds by default (`tool_timeout_sec`). arqui's waits stay under that
(45 seconds), so there's nothing to change.

**Antigravity**, in `mcp_config.json` (global, or `.agents/mcp_config.json` in a project):

```json
{
  "mcpServers": {
    "arqui": {
      "command": "node",
      "args": ["/absolute/path/to/arqui/dist/index.js"],
      "tools": { "request_decision": { "eager": true } }
    }
  }
}
```

`"eager": true` matters: by default Antigravity shows the model only the names of a server's tools, and
reads a tool's description from disk when it thinks of using it. With it, `request_decision`'s description
(which says when to open a view) is in front of the model all the time, as in the other clients.

## When the agent opens a view by itself

You don't have to ask for arqui. The agent opens a view when its answer would compare two or more
engineering paths (libraries, architectures, data models, APIs, infra, migrations, designs) at more than a
few short paragraphs: a question like "X or Y?", "how should we…?" or "what are our options for…?", or a
fork with real trade-offs in the middle of a task. The rule of thumb it's given: if it would write a table,
or pros and cons for each option, it shows the view instead. Short answers with one clear path stay in the
chat.

The rule is given twice, because clients show different things to the model:

| Where | Seen by |
|---|---|
| The server's MCP `instructions` (the first 512 characters hold the whole rule, as Codex advises) | Claude Code, OpenCode and Codex put them in the prompt, even when the tools themselves are deferred |
| The start of `request_decision`'s description | Every client, once it shows the tool (Antigravity: with `"eager": true`, see above) |

To open one on purpose, just ask: "show me the options in arqui".

## Environment variables

| Variable | Default | Effect |
|---|---|---|
| `ARQUI_TIMEOUT_MS` | *(unset: no timeout)* | Give up waiting for the developer after this many milliseconds (outcome `timeout`). The clock runs across "still waiting" and "away" results and restarts after each question |
| `ARQUI_WAIT_SLICE_MS` | `45000` | The longest one call waits before it returns "still waiting" and the agent calls `wait_decision` again. Keep it under your client's tool-call timeout (Codex: 60 s by default) |
| `ARQUI_AWAY_GRACE_MS` | *(unset: off)* | End the wait (`away`) once the developer has been out of the view this long, so the agent's chat is free without Esc. Off by default: the agent keeps waiting wherever they are |
| `ARQUI_OPEN_GRACE_MS` | `30000` | Before the developer has looked at the view at all: how long the first wait lasts before `away`, with the link for the agent to pass on |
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
| One wait, at most | 45 s (configurable) |
| The developer out of the view before the agent stops waiting | never (configurable) |
| Page status poll | every 2 s |
| An open decision with no activity and no waiting agent is dropped | after 2 h |
| A settled decision stays viewable | 10 min |
| HTTP server shutdown when idle | 30 s (configurable) |

## No timeout by default

Discussions can take a while, so a decision stays open as long as the developer needs. That doesn't keep
the agent stuck:

- Each call waits at most 45 seconds, under any client's tool-call limit, then the agent calls again by
  itself. Leaving the view doesn't stop it, unless `ARQUI_AWAY_GRACE_MS` is set.
- **Esc** while the agent waits stops the wait, not the decision: the view keeps working. The agent handles
  what the developer writes, then calls `wait_decision`, which picks up what happened there.
- A view left open with no activity and no waiting agent is dropped after 2 hours. **Not now**, **Stop task**
  or `ARQUI_TIMEOUT_MS` close it sooner.
