# Development

## Scripts

| Command | What it does |
|---|---|
| `npm run build` | Compile `src/` to `dist/` |
| `npm run dev` | Compile on every change (`tsc --watch`) |
| `npm run preview -- [payload.json] [--no-open] [--layout=a\|b] [--lang=es]` | Open the decision view without an agent (see below) |
| `npm test` | Run the six smoke suites |
| `npm run test:package` | Pack the npm package, install it in an empty folder and run it from there (needs the network) |
| `node dist/index.js setup --dry-run` | Show what `reasonboard setup` would change on this machine, without changing it |
| `node scripts/call.mjs <payload.json> [tool]` | Start the server, call one tool, print the result |
| `node scripts/call.mjs --list` | Print the tools and their generated JSON Schemas |

## Preview mode

```bash
npm run preview -- examples/zustand-to-jotai.json
npm run preview -- examples/monorepo-vs-split.json
```

The monorepo example also has a composed `overview`, so its decision page shows the agent's own sections
(per-option tabs, the diagram and the comparison placed among them). The other example shows the default.

This opens the decision view for a payload, with a **simulated agent**:

- Questions get a canned answer after about 2.5 seconds.
- Auto-named topics get renamed.
- Asking about an "alternative" adds an option, so you can see revisions.
- Asking for a "graph", "chart", "diagram" or "table" adds a section on the page you asked from (a deep dive
  that's already shown, else the decision page overview), so you can see [UI on demand](discussion.md#asking-for-new-ui).
- Deep dives arrive in parts (the first section, then the rest), as a real agent sends them.
- **Dive into** gets a complete, made-up deep dive. Options alternate between two page layouts, `a` and `b`,
  which between them use every block kind, so you can see that options get different pages. Force one for
  every option with `--layout=a` or `--layout=b`. In layout `a`, the first option leaves the wireframes out,
  as an option with no visible change would.
- With `REASONBOARD_AWAY_GRACE_MS=3000 npm run preview`, leaving the page (another app, another tab) for 3 seconds
  makes the agent stop waiting, as a real one would with that setting. The terminal then plays its chat: type `continue`, `pick <optionId>` (answering in the chat, which closes the view
  with **Decided in the terminal**) or `decline`.
- `--lang=es` shows the view in Spanish, as if the agent wrote in it: the default example and the simulated answers are
  translated with `scripts/preview.es.json`. Another payload stays as it is, and another language only changes the
  page's own text.
- When you click, the outcome is printed in the terminal, and the preview stays up a few seconds so the
  page can show it.

In preview mode the `ui/` files are re-read on every request, so you can **edit the UI and just reload the
page**. Changes to `src/` need `npm run build` and a restart of the preview.

## Tests

`npm test` runs six suites against the built code. Build first. On every push to `main` or `dev`, and on pull requests, GitHub Actions
runs them and `test:package` on Ubuntu, macOS and Windows with Node 20 and 22, and on Alpine, Debian and Fedora
(`.github/workflows/test.yml`).

| Suite | Covers |
|---|---|
| `scripts/smoke-http.mjs` | Tokens, Host check, CSP, assets, path traversal, expiry, no HTML assignment in the page code |
| `scripts/smoke-i18n.mjs` | Every text the UI asks for is in `en.json` and the other way round, each translation has the same keys and placeholders, the English in the HTML matches, and a decision's language reaches the page |
| `scripts/smoke-setup.mjs` | `reasonboard setup` and `reasonboard allow` on a throwaway home folder: each agent's registration and rule, existing settings and comments kept, broken files left alone |
| `scripts/smoke-open.mjs` | Which command opens the browser on each OS, run for real against stand-ins on macOS and Linux; the display and editor found when the client passes few variables; the home folder check |
| `scripts/smoke-handoff.mjs` | Choose, stop, timeout, a cancelled call leaving the view open, progress heartbeats, CSRF checks, first-outcome-wins, short waits ("still waiting"), presence (leaving the view, never looking at it), `close_decision` |
| `scripts/smoke-threads.mjs` | The discussion: queueing, reminders, revisions and their guardrails, limits, auto-named topics, cancelling messages, stop, deep dives (per-option pages, every block kind, files, sent in parts), the decision page overview, patches, option diagrams built from changes, suggested questions, references, and UI on demand (the page a question was asked on, additions to a deep dive or the overview) |

They play both sides: the developer with raw HTTP requests, like the page, and the agent through the same
functions the MCP tools use.

## Adding a coding agent to `setup`

Each agent is one entry in `AGENTS` (`src/allow.ts`):

| Field | What it says |
|---|---|
| `installed` | Whether the agent is on this machine: its command (`onPath`) or its settings folder |
| `registered` | Whether reasonBoard is already one of its servers |
| `register` | How to add it. `addServer` covers JSON settings; use the agent's own command if it rewrites its file while running, as Claude Code does |
| `file`, `edit` | Where the "allow reasonBoard's tools" rule goes, and the file's new text. Return the same text when the rule is there, or `{ manual }` when the developer has to do it |

Use the formats in the agent's own documentation, and allow only reasonBoard: never turn on a global auto-approve.
Then add a case to `scripts/smoke-setup.mjs`, and the agent to the lists in
[Configuration](configuration.md#set-up-your-agents). The tests never touch your own settings; when trying
`setup` by hand, use `--dry-run`.

## Adding a language

The page's own text lives in `ui/locales/`, one JSON file per language. `en.json` is the source: each entry has its
text and, where it helps, a `note` saying what it's for and how long it may be.

1. Copy `en.json` to `ui/locales/<code>.json` (`pt.json`, or `pt-BR.json` for one region) and translate each entry
   as `"key": "text"`, without the notes. Keep the `{placeholders}` as they are.
2. Texts that count something have one form per plural category of the language
   ([`Intl.PluralRules`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules)):
   `{ "one": "…", "other": "…" }`. `other` is always needed.
3. Run `npm run build` and `npm test`, then look at it with `npm run preview -- --lang=<code>`.

Nothing else to register: the server serves the catalogs it finds when it starts.

**New text in the UI** goes in `en.json` and every other catalog, and the code asks for it with `tr('key')`, or
`rich('key', { name: element })` when part of it is an element. Text in the HTML has `data-i18n="key"`. Don't join
pieces of a sentence in the code: the order changes between languages.

## Talking to the server by hand

A stdio MCP server reads one JSON-RPC message per line. Start `node dist/index.js` and paste, in order:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"manual","version":"0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
```

For a graphical client, use the MCP Inspector: `npx @modelcontextprotocol/inspector node dist/index.js`.

## Rules for working on the code

- **Never write to stdout** in the server (`console.log`). Stdout carries the MCP protocol, and a stray line
  breaks the connection. Use `console.error`.
- **Never render agent text as HTML** in `ui/app.js`. Use the `h()` helper and text nodes. There are no
  `style` attributes either, because the CSP blocks them: use classes, or `element.style` from JavaScript.
- **After changing `src/`**, rebuild, and reconnect the MCP server in Claude Code.
- **A new file in `ui/`** is only served once it is listed in `ASSETS` in `src/http.ts` (exact names, no path handling;
  the catalogs in `ui/locales/` are listed by themselves). Add it to the asset list in `scripts/smoke-http.mjs` too, so the
  no-HTML-assignment check covers it. A running preview has to be restarted to serve it.

## Logs

Everything reasonBoard writes to stderr (decisions opened, outcomes, HTTP errors) ends up in Claude Code's MCP logs.
On Windows they're under:

```
%LOCALAPPDATA%\claude-cli-nodejs\Cache\<project>\mcp-logs-reasonboard\
```

Those logs also record every tool call (`Calling MCP tool: request_decision`), which is the quickest way to
tell whether the agent actually called reasonBoard.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| The agent answers in text and no browser opens | The agent didn't call the tool (check the logs). Name it in your prompt: "use the reasonBoard request_decision tool" |
| The page loads but shows an error, or no option cards | The running server is older than the page. Reconnect it with `/mcp` |
| The browser doesn't open | Headless machine, or `REASONBOARD_NO_OPEN` is set. Open the URL from the first progress message |
| A tool that exists isn't listed | Claude Code cached the tool list. Reconnect with `/mcp` |
| The agent stops waiting while you're away from the page | `REASONBOARD_AWAY_GRACE_MS` is set: that frees its chat for your answer. Write to it when you're back (even "continue"), or unset it |
| The view says "Agent not responding", or the client asks for permission again and again | The client asks before each reasonBoard call. [Allow the tools once](configuration.md#allow-reasonboards-tools-once) |
| `setup` doesn't find an agent | Its command isn't on the PATH and it has no settings folder yet. Start the agent once, or name it: `setup codex` |
| `setup` says a file is not valid JSON | Fix the file first: reasonBoard leaves it alone rather than risk your settings |
| The agent still asks after `setup` | Start a new session. If it still asks, one of your own `ask` or `deny` rules, or a company policy, comes first |
| Your client ends reasonBoard's tool calls with a timeout | Its tool-call limit is below 45 s. Lower `REASONBOARD_WAIT_SLICE_MS` under it |
| `npm run preview` fails with a module or import error | Run `npm run build`: the preview runs the compiled code in `dist/` |
| **Download PNG** saves an `.svg` file instead | The browser refuses to read back a canvas drawn from a `<foreignObject>` (older Safari). The SVG is the same picture: open it in a browser, or use Chrome, Edge or Firefox for PNGs |
| **Copy as image** shows a red icon | The browser can't put images on the clipboard (no `ClipboardItem`), or the page isn't on `127.0.0.1`/`localhost`. **Download PNG** still works. The cause is in the browser console |
| A new `ui/` module fails to load (404 in the console) | It isn't listed in `src/http.ts`, or the server was started before it was. See the rules above |
