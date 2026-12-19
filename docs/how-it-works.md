# How it works

## The pieces

arqui is one Node.js process with two faces:

```
┌──────────────── arqui process ─────────────────┐
│                                                │
│  MCP server (stdio)        HTTP server         │
│  talks to the agent        127.0.0.1:<random>  │
│        │                         │             │
│        └──────── store ──────────┘             │
│          decisions, threads, outcomes          │
└────────────────────────────────────────────────┘
        ▲                          ▲
   Claude Code               the browser page
  (JSON-RPC over           (ui/index.html, app.js,
   stdin/stdout)            styles.css)
```

- **MCP server (stdio).** Claude Code starts arqui as a child process and talks JSON-RPC over stdin and
  stdout. This is where the tools `request_decision` and `continue_decision` live.
- **HTTP server.** It's started lazily on the first decision and bound to `127.0.0.1` on a port the OS picks.
  It serves the page and a small JSON API the page uses. When no decision is open it shuts down after a
  grace period, and it starts again on the next decision.
- **Store.** It keeps decisions in memory. Nothing is written to disk, and everything disappears when the
  process ends.
- **The page.** Plain HTML, CSS and JavaScript with no framework and no CDN, so it works offline under a
  strict CSP.

## Lifecycle of a decision

```mermaid
sequenceDiagram
    participant A as Agent
    participant M as arqui (MCP)
    participant B as Browser page
    A->>M: request_decision(options, pros/cons, topology…)
    M->>M: validate, create decision (id + secret token)
    M->>B: open http://127.0.0.1:port/d/<id>?t=<token>
    Note over A,M: the tool call blocks (progress heartbeat every 15 s)
    B->>M: developer asks a question
    M-->>A: result: status "question"
    A->>A: reads code, researches
    A->>M: continue_decision(answers, optional revisions)
    M->>B: answer appears in the thread
    Note over A,M: blocks again
    B->>M: developer clicks an option
    M-->>A: result: status "decided" + rationale
```

A decision is **open** until it settles exactly once. The first outcome wins, and later clicks get `409`.

| Outcome | Caused by |
|---|---|
| `decided` | The developer confirms an option |
| `cancelled` | The developer clicks **Not now** |
| `stopped` | The developer clicks **Stop task** |
| `aborted` | The agent's call was cancelled (Esc in Claude Code) or the client disconnected |
| `timeout` | Only if `ARQUI_TIMEOUT_MS` is set. By default there is no timeout |

`question` is not an outcome: the decision stays open, and the agent answers with `continue_decision`.

While a decision is open, the agent is in one of two states:

- **Waiting:** blocked inside a tool call. A question you ask is delivered immediately.
- **Working:** the tool returned a question and the agent is researching. New questions are **queued** and
  delivered on its next `continue_decision` call.

## Source map

| File | Responsibility |
|---|---|
| `src/index.ts` | MCP server: registers the three tools, formats the results for the agent |
| `src/schema.ts` | zod schemas: the decision request, submissions, developer messages, `continue_decision` input |
| `src/blocks.ts` | The deep-dive block catalog: each kind's schema and the spec the agent is sent, the page structure, validation |
| `src/common.ts` | Shared schema pieces: ids, change marks, graph checks, project paths |
| `src/store.ts` | In-memory decisions, threads, outcomes, limits, waiting logic, revisions |
| `src/handoff.ts` | Opens the decision, opens the browser, heartbeats, `continueDecision` rules |
| `src/http.ts` | The local HTTP server: routes, security checks, serving the page |
| `src/open.ts` | Opens the default browser without a shell |
| `src/editor.ts` | Which editor project references open (picker, `ARQUI_EDITOR`, detection) |
| `src/files.ts` | Read-only project access: the file tree, the current content of files a deep dive lists, and symbol definitions for editor links, with the safety checks |
| `ui/index.html` | Decision page skeleton |
| `ui/dive.html` | Deep-dive page skeleton |
| `ui/shared.js` | Shared by both pages: DOM helpers, API client, Markdown, the graph renderer and layout |
| `ui/app.js` | The decision page: cards, overview, matrix, diagram, decision bar |
| `ui/panel.js` | The discussion panel, the same on every page; keeps your place across pages and tabs |
| `ui/picker.js` | The panel's context picker: point at the page like the browser inspector, and a line saying where and what lands in the message |
| `ui/export.js` | Copy or download any section (or block) as a PNG image |
| `ui/blocks.js` | One renderer per block kind, shared by the decision page's overview and the deep dives |
| `ui/dive.js` | The deep-dive page: draws the sections the agent built for the option |
| `ui/styles.css` | Styles, light and dark |
| `examples/*.json` | Example decision payloads |
| `scripts/` | Preview mode, test suites, a manual tool caller |

## Design choices worth knowing

- **The tool call blocks while the developer reads.** The agent gets the answer as the tool result, so it can
  keep going in the same turn with no polling and no second message.
- **The page polls every 2 seconds** instead of using WebSockets. It sends the version it already has
  (`?v=`), so an unchanged decision costs a tiny `{ unchanged: true }` answer.
- **Deep dives are separate routes**, one browser tab per option, so options can be compared side by side.
  Tabs talk to each other with `BroadcastChannel` ("Select this option").
- **The UI is loaded once, at startup.** A running server always serves the page that matches its own code.
  After a rebuild, reconnect the MCP server (`/mcp` in Claude Code) to get the new page.
- **Option diagrams are changes, not copies.** The agent lists what an option adds, changes and removes;
  the server builds each option's full graph and marks its nodes. The page compares edges with
  `currentTopology` to find new and dropped connections. That's less to write and more reliable than asking
  the agent to repeat today's graph and label every edge.
- **Deep dives are composed, not fixed.** For each option the agent builds the page from a catalog of blocks
  named after data shapes (graph, tree, sequence, entities, metrics…), so any engineering area fits. The catalog travels in the
  tool result, only when needed, to keep the always-loaded schemas small.
- **The layout engine is written in-house.** It's a small layered layout (break cycles, rank by longest path,
  reduce crossings with virtual nodes for long edges). It's enough for 30 nodes and avoids a dependency.
