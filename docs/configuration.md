# Configuration

## Requirements

- Node.js 20 or later
- An MCP client that supports stdio servers, such as Claude Code, OpenCode, Codex or Antigravity

## Set up your agents

```bash
npx reasonboard setup
```

There is nothing to clone or build, and your projects can be in any language: Node only runs the server.

It finds the coding agents on this machine, shows what it would change, and asks two separate questions:

1. **Register reasonBoard** for all your projects? (An existing registration is kept as it is.)
2. **Allow reasonBoard's tools?** This one is optional. It shows the exact rule and the file it goes in for each agent. If you say no,
   reasonBoard works the same, but the agent may ask you before each call: see [why that matters](#allow-reasonboards-tools-once).

It covers Antigravity CLI, Claude Code, Codex, Cursor, Gemini CLI, Cline CLI, Zed and OpenCode. Comments and
other settings in their files are kept, a file that doesn't parse is left alone, and running it again changes
nothing. Then start a new session in each agent.

```
reasonBoard can be registered in these agents:

  Claude Code  already registered
  Codex        register reasonBoard

Register reasonBoard in these agents? [y/N] y

Optional: let them use reasonBoard's 5 tools without asking each time. It covers only reasonBoard's tools:
everything else your agents do is asked as before. This is what would be added:

  Claude Code  mcp__reasonboard__* in permissions.allow
               /home/you/.claude/settings.json
  Codex        default_tools_approval_mode = "approve" in [mcp_servers.reasonboard]
               /home/you/.codex/config.toml

Allow reasonBoard's tools? [y/N]
```

| Option | Effect |
|---|---|
| `setup codex zed` | Only the agents you name: `antigravity`, `claude`, `codex`, `cursor`, `gemini`, `cline`, `zed`, `opencode` |
| `--dry-run` | Show the changes and stop |
| `--yes` | Don't ask (for scripts). Only registers, unless you add `--allow` |
| `--allow` | Allow reasonBoard's tools too, without the second question |
| `--no-allow` | Don't allow them, and skip the second question |

Cursor gets a question of its own: the rule goes in a file whose list replaces the one in Cursor's settings.

An agent counts as installed when its command is on the PATH or its settings folder exists. reasonBoard is registered
as `npx -y reasonboard`.

**To undo it**, see [Uninstall](#uninstall).

The sections below do the same by hand.

## Uninstall

```bash
npx reasonboard uninstall
```

It shows what it will remove, asks, and takes out of each agent reasonBoard's registration and the rules that allow its tools,
including ones you added by hand to the same lists. Everything else in those files stays, comments included, and so do the decision
records in your projects. It takes agent names, `--dry-run` and `--yes`, like `setup`.

What it leaves for you, and says so when it finds it:

- **Registrations inside a project**, like a `.mcp.json`: it doesn't search your projects.
- **A settings file that doesn't parse**, or a Codex entry written in a form it doesn't edit.

If you installed the package globally, also run `npm uninstall -g reasonboard`. To remove only the rule and keep reasonBoard, delete
it from the file in [the table below](#allow-reasonboards-tools-once).

## Register with Claude Code

```bash
claude mcp add --scope user reasonboard -- npx -y reasonboard
```

`--scope user` makes reasonBoard available in every project. Leave it out to register it only for the current one.

Check it with `claude mcp list` (it should say `✔ Connected`). Remove it with
`claude mcp remove --scope user reasonboard`.

## Register with other clients

Always the same command: `npx -y reasonboard`. After editing a file, start a new session in the client.

> **On Windows**, `npx` is a batch file, which some clients can't start directly. If the server doesn't start, use
> `cmd` as the command and `/c`, `npx`, `-y`, `reasonboard` as its arguments. `setup` registers it that way on Windows.

**Codex**, in `~/.codex/config.toml`:

```toml
[mcp_servers.reasonboard]
command = "npx"
args = ["-y", "reasonboard"]
startup_timeout_sec = 60
```

Codex gives a server 10 seconds to start by default, and the first `npx` run also downloads the package:
`startup_timeout_sec` leaves room for it. Codex ends a tool call after 60 seconds by default (`tool_timeout_sec`).
reasonBoard's waits stay under that (45 seconds), so there's nothing to change there.

**OpenCode**, in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "mcp": {
    "reasonboard": { "type": "local", "command": ["npx", "-y", "reasonboard"], "enabled": true }
  }
}
```

In OpenCode 2 the servers go in `mcp.servers` instead of `mcp`, without `enabled`.

**Antigravity**, in `~/.gemini/config/mcp_config.json` (or `.agents/mcp_config.json` in a project):

```json
{
  "mcpServers": {
    "reasonboard": {
      "command": "npx",
      "args": ["-y", "reasonboard"],
      "tools": { "request_decision": { "eager": true } }
    }
  }
}
```

`"eager": true` matters: by default Antigravity shows the model only the names of a server's tools, and
reads a tool's description from disk when it thinks of using it. With it, `request_decision`'s description
(which says when to open a view) is in front of the model all the time, as in the other clients.

**Cursor, VS Code, Windsurf, Gemini CLI and Cline CLI** use the same shape:

```json
{
  "mcpServers": {
    "reasonboard": { "command": "npx", "args": ["-y", "reasonboard"] }
  }
}
```

| Client | File |
|---|---|
| Cursor | `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project |
| VS Code (Copilot) | `~/.copilot/mcp-config.json`. Add `"type": "stdio"` and `"tools": ["*"]` to the entry |
| Windsurf (now Devin Desktop) | `~/.config/devin/mcp_config.json`, or `%APPDATA%\devin\mcp_config.json` on Windows |
| Gemini CLI | `~/.gemini/settings.json` |
| Cline CLI | `~/.cline/data/settings/cline_mcp_settings.json` |

VS Code's older `mcp.json` (**MCP: Open User Configuration**, or `.vscode/mcp.json`) calls the list `servers`, not
`mcpServers`. It belongs to the Local harness, which VS Code removes in February 2027.

**Zed** calls them `context_servers`, in its `settings.json` (`~/.config/zed/`, or `%APPDATA%\Zed\` on Windows):

```json
{
  "context_servers": {
    "reasonboard": { "command": "npx", "args": ["-y", "reasonboard"], "env": {} }
  }
}
```

## Run it from source

To work on reasonBoard itself, or to try a change before it's released:

```bash
npm install
npm run build        # compiles src/ to dist/
node dist/index.js setup
```

This registers `node <this copy's dist/index.js>` instead of `npx`. An agent that already has reasonBoard registered
keeps the entry it has: remove it first to switch between the two, or if you move the folder. By hand, use the
**absolute** path, because clients start the server from your project's directory:

```bash
claude mcp add --scope user reasonboard -- node /absolute/path/to/reasonboard/dist/index.js
```

> **After every `npm run build`, reconnect the server** (`/mcp` in Claude Code). A running server keeps the
> code, and the page, that it started with.

## Allow reasonBoard's tools once

Many clients ask before each MCP tool call. With reasonBoard that is a lot of prompts: while you're in the view, the
agent calls `wait_decision` again every 45 seconds, and every answer or deep dive is a call too. The prompt
appears in the client, not in the view, so the agent looks stuck until you go and approve it.

Only you can allow the tools: a server can't do it for itself. `setup` offers it as an optional question. If you said no there,
or registered reasonBoard by hand, this adds only the rule, wherever reasonBoard is registered in your user settings:

```bash
npx reasonboard allow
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
- **VS Code, Windsurf, Copilot CLI, the Antigravity app** and others: when the prompt appears, choose the option that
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

## macOS, Linux, WSL and remote machines

The page opens in your default browser. If it can't, the agent has the link and gives it to you: open it yourself.

| Where | How the page opens |
|---|---|
| Windows, macOS | The default browser |
| Linux with a desktop | `xdg-open` (package `xdg-utils`), or `gio` |
| WSL | Your Windows browser. The links to project files don't open an editor on Windows yet |
| Remote through VS Code (SSH, containers) | VS Code opens it on your computer and forwards the port, when the agent runs in its terminal |
| Remote through plain SSH, or no desktop | It doesn't open. The page is served on the remote machine's `127.0.0.1`, on a port that changes: forward the one in the link, e.g. `ssh -L 41234:127.0.0.1:41234 user@host`, then open the link |

**The server doesn't start in a desktop app (Cursor, Zed…)**, but `npx` works in your terminal: apps opened from the Dock or
a menu may not see a Node installed with nvm, fnm or similar. Use the full path that `which npx` prints as the
command, or open the app from the terminal.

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
claude mcp add --scope user reasonboard -e REASONBOARD_TIMEOUT_MS=900000 -- npx -y reasonboard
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
