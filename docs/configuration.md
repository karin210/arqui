# Configuration

## Requirements

- Node.js 20 or later
- An MCP client that supports stdio servers, such as Claude Code, OpenCode, Codex or Antigravity

## Install and build

```bash
npm install
npm run build        # compiles src/ to dist/
```

## Set up your agents

```bash
node /absolute/path/to/reasonboard/dist/index.js setup
```

It finds the coding agents on this machine, shows what it would change, asks once, and then for each one:

1. **registers reasonBoard** for all your projects (an existing registration is kept as it is);
2. **allows reasonBoard's tools**, so the agent doesn't ask before every call. See [why that matters](#allow-reasonboards-tools-once).

It covers Antigravity CLI, Claude Code, Codex, Cursor, Gemini CLI, Cline CLI, Zed and OpenCode. Comments and
other settings in their files are kept, a file that doesn't parse is left alone, and running it again changes
nothing. Then start a new session in each agent.

```
reasonBoard can be set up in these agents:

  Claude Code  already registered, allow its tools
  Codex        register reasonBoard, allow its tools
  OpenCode     already registered, its tools are allowed

With its tools allowed, an agent opens and updates the decision view without asking you each time.
The rule covers only reasonBoard: everything else your agents do is asked as before.

Go ahead? [y/N]
```

| Option | Effect |
|---|---|
| `setup codex zed` | Only the agents you name: `antigravity`, `claude`, `codex`, `cursor`, `gemini`, `cline`, `zed`, `opencode` |
| `--dry-run` | Show the changes and stop |
| `--yes` | Don't ask (for scripts) |
| `--no-allow` | Only register: the agents keep asking before each tool |

Cursor gets a question of its own: the rule goes in a file whose list replaces the one in Cursor's settings.

An agent counts as installed when its command is on the PATH or its settings folder exists. reasonBoard is registered
as `node <this copy's dist/index.js>`: if you move the folder, remove the old entry and run `setup` again.

**To undo it**, remove the `reasonboard` server from the agent (`claude mcp remove --scope user reasonboard` in Claude Code,
its entry in the settings file elsewhere) and the rule from [the table below](#allow-reasonboards-tools-once). reasonBoard
has no command for it, and changes nothing else.

The sections below do the same by hand.

## Register with Claude Code

```bash
claude mcp add --scope user reasonboard -- node /absolute/path/to/reasonboard/dist/index.js
```

- `--scope user` makes reasonBoard available in every project. Leave it out to register it only for the current one.
- Use the **absolute** path to `dist/index.js`. Claude Code starts the server from your project's directory,
  not from reasonBoard's.
- Running the built file with `node` avoids `npx`/`tsx` path problems on Windows.

Check it with `claude mcp list` (it should say `✔ Connected`). Remove it with
`claude mcp remove --scope user reasonboard`.

> **After every `npm run build`, reconnect the server** (`/mcp` in Claude Code). A running server keeps the
> code, and the page, that it started with.

## Register with other clients

Always the same command: `node /absolute/path/to/reasonboard/dist/index.js`.

**OpenCode**, in `opencode.jsonc`:

```jsonc
{
  "mcp": {
    "reasonboard": { "type": "local", "command": ["node", "/absolute/path/to/reasonboard/dist/index.js"], "enabled": true }
  }
}
```

**Codex**, in `~/.codex/config.toml`:

```toml
[mcp_servers.reasonboard]
command = "node"
args = ["/absolute/path/to/reasonboard/dist/index.js"]
```

Codex ends a tool call after 60 seconds by default (`tool_timeout_sec`). reasonBoard's waits stay under that
(45 seconds), so there's nothing to change.

**Antigravity**, in `mcp_config.json` (global, or `.agents/mcp_config.json` in a project):

```json
{
  "mcpServers": {
    "reasonboard": {
      "command": "node",
      "args": ["/absolute/path/to/reasonboard/dist/index.js"],
      "tools": { "request_decision": { "eager": true } }
    }
  }
}
```

`"eager": true` matters: by default Antigravity shows the model only the names of a server's tools, and
reads a tool's description from disk when it thinks of using it. With it, `request_decision`'s description
(which says when to open a view) is in front of the model all the time, as in the other clients.

**Cursor** (`~/.cursor/mcp.json`), **Gemini CLI** (`~/.gemini/settings.json`) and **Cline CLI**
(`~/.cline/data/settings/cline_mcp_settings.json`) use the same shape:

```json
{
  "mcpServers": {
    "reasonboard": { "command": "node", "args": ["/absolute/path/to/reasonboard/dist/index.js"] }
  }
}
```

**Zed** calls them `context_servers`, in its `settings.json` (`~/.config/zed/`, or `%APPDATA%\Zed\` on Windows):

```json
{
  "context_servers": {
    "reasonboard": { "command": "node", "args": ["/absolute/path/to/reasonboard/dist/index.js"], "env": {} }
  }
}
```

## Allow reasonBoard's tools once

Many clients ask before each MCP tool call. With reasonBoard that is a lot of prompts: while you're in the view, the
agent calls `wait_decision` again every 45 seconds, and every answer or deep dive is a call too. The prompt
appears in the client, not in the view, so the agent looks stuck until you go and approve it.

Only you can allow the tools: a server can't do it for itself. `setup` does it, after asking. If you registered
reasonBoard by hand, this adds only the rule, wherever reasonBoard is registered in your user settings:

```bash
node /absolute/path/to/reasonboard/dist/index.js allow
```

`--dry-run` shows what it would do. Name the agents when reasonBoard is registered only inside a project
(`allow antigravity claude`).

To do it by hand, this is what it writes:

| Agent | File | Rule |
|---|---|---|
| Antigravity CLI | `~/.gemini/antigravity-cli/settings.json` | `"permissions": { "allow": ["mcp(reasonboard/*)"] }` |
| Claude Code | `~/.claude/settings.json` | `"permissions": { "allow": ["mcp__reasonboard__*"] }` |
| Codex | `~/.codex/config.toml` | `default_tools_approval_mode = "approve"` under `[mcp_servers.reasonboard]` |
| Cursor | `~/.cursor/permissions.json` | `"mcpAllowlist": ["reasonboard:*"]`. This list **replaces** the one in Cursor's settings, so `setup` asks about it separately, and `allow` only starts it when you name `cursor` |
| Gemini CLI | `~/.gemini/settings.json` | `"trust": true` in `mcpServers.reasonboard` |
| Cline CLI | `~/.cline/data/settings/cline_mcp_settings.json` | The five tool names in `autoApprove`, in `mcpServers.reasonboard` |
| Zed | `settings.json` | `"mcp:reasonboard:<tool>": { "default": "allow" }` for each tool, in `agent.tool_permissions.tools` |

Agents the command doesn't cover:

- **OpenCode** allows tools by default: nothing to do, unless your own rules ask.
- **VS Code, Copilot CLI, the Antigravity app** and others: when the prompt appears, choose the option that
  remembers the approval instead of allowing it once. It may cover only the tool being asked about, so expect it
  up to five times.

On a machine managed by a company, an admin policy can override these rules.

The rules use the name `reasonboard`: if you registered the server under another name, add them by hand.

**What you're allowing:** reasonBoard's tools show a page on your machine and read files of the project; they don't
write files or run commands. `close_decision` records a choice you made in the chat: with the rule, only the
agent's own question ("Close the decision view and go with *X*?") stands before it. To keep a prompt there,
allow the other four by name instead.

## When the agent opens a view by itself

You don't have to ask for reasonBoard. The agent opens a view when its answer would compare two or more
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

To open one on purpose, just ask: "show me the options in reasonBoard".

## Environment variables

| Variable | Default | Effect |
|---|---|---|
| `REASONBOARD_TIMEOUT_MS` | *(unset: no timeout)* | Give up waiting for the developer after this many milliseconds (outcome `timeout`). The clock runs across "still waiting" and "away" results and restarts after each question |
| `REASONBOARD_WAIT_SLICE_MS` | `45000` | The longest one call waits before it returns "still waiting" and the agent calls `wait_decision` again. Keep it under your client's tool-call timeout (Codex: 60 s by default) |
| `REASONBOARD_AWAY_GRACE_MS` | *(unset: off)* | End the wait (`away`) once the developer has been out of the view this long, so the agent's chat is free without Esc. Off by default: the agent keeps waiting wherever they are |
| `REASONBOARD_OPEN_GRACE_MS` | `30000` | Before the developer has looked at the view at all: how long the first wait lasts before `away`, with the link for the agent to pass on |
| `REASONBOARD_NO_OPEN` | *(unset)* | Don't open the browser. The URL still appears in the first progress message. Useful on headless machines and in tests |
| `REASONBOARD_IDLE_SHUTDOWN_MS` | `30000` | How long the HTTP server stays up after the last open decision settles |
| `REASONBOARD_EDITOR` | *(detected, else `vscode`)* | The editor that clickable references open: `zed`, `vscode`, `cursor`, `windsurf`, `vscodium`, `idea`, `webstorm`, `pycharm`, `phpstorm`, `goland`, `rider`. Detection only works when Claude Code runs in an editor's terminal. The page's **Linked editor** picker overrides it until the MCP server restarts |
| `REASONBOARD_UI_LIVE` | *(unset)* | Re-read `ui/` files on every request instead of once at startup. Set automatically by `npm run preview` |

To pass one through Claude Code:

```bash
claude mcp add --scope user reasonboard -e REASONBOARD_TIMEOUT_MS=900000 -- node /absolute/path/to/reasonboard/dist/index.js
```

## Timings

| What | Value |
|---|---|
| Progress heartbeat while the agent waits | every 15 s |
| One wait, at most | 45 s (configurable) |
| The developer out of the view before the agent stops waiting | never (configurable) |
| The agent's next call is overdue after "still waiting" (the page says to check its terminal) | 15 s |
| The agent has been working on a question this long (the page suggests the same) | 60 s |
| Page status poll | every 2 s |
| An open decision with no activity and no waiting agent is dropped | after 2 h |
| A settled decision stays viewable | 10 min |
| HTTP server shutdown when idle | 30 s (configurable) |

## No timeout by default

Discussions can take a while, so a decision stays open as long as the developer needs. That doesn't keep
the agent stuck:

- Each call waits at most 45 seconds, under any client's tool-call limit, then the agent calls again by
  itself. Leaving the view doesn't stop it, unless `REASONBOARD_AWAY_GRACE_MS` is set.
- **Esc** while the agent waits stops the wait, not the decision: the view keeps working. The agent handles
  what the developer writes, ending each reply with a line saying the view is paused. When they say
  "continue", it calls `wait_decision`, which picks up what happened there.
- A view left open with no activity and no waiting agent is dropped after 2 hours. **Stop task**
  or `REASONBOARD_TIMEOUT_MS` close it sooner.
