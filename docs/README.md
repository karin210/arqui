# reasonBoard

**reasonBoard** is an MCP server that turns a project decision into something the developer can *see and click*,
instead of a wall of agent text.

When a developer asks their coding agent about a trade-off ("should we move from zustand to jotai?",
"should auth live in the frontend or the API?"), the agent calls reasonBoard with structured options. reasonBoard opens
an interactive page in the developer's browser with option cards, pros and cons, a weighted comparison and
architecture diagrams. The developer can discuss the options with the agent right there, then clicks their
choice, and the decision goes back to the agent.

```
developer ──asks──▶ agent ──request_decision──▶ reasonBoard ──opens──▶ browser view
                      ▲                                             │
                      └──────── choice (or questions) ◀─────────────┘
```

## Main features

| Feature | What it gives you |
|---|---|
| **Structured decisions** | The agent sends options, pros/cons, effort/risk/reversibility, weighted criteria and a diagram of what changes, all validated before anything opens. |
| **Interactive view** | The option cards, then sections the agent composes for the decision (trees, sequences, metrics, data models… per option as tabs), the comparison matrix and a diagram of what each option adds, changes or removes. |
| **Discussion panel** | Ask the agent questions while you read. It can read your code before answering, and can revise or add options. Point at anything on the page, like the browser inspector's element picker, and the agent suggests two questions about it. |
| **UI on demand** | Ask in the discussion for a new chart, diagram or table and it's added to the page you're on: a deep dive (about that option) or the decision page. Ask to assess another option and it's added to the decision page, wherever you asked. New parts are tagged **New** and fade in. |
| **Sections as images** | Copy any section or block (a table, a chart, a diagram…) to the clipboard as a PNG, or download it, to paste into a chat, a PR or a document. |
| **Deep dive** | Open any option in its own tab. The agent composes the page from 16 block kinds (graphs, trees, sequence diagrams, data models, metrics, code, wireframes, risks…) to fit the decision, from frontend state to CI, infra, data or embedded. The same decision bar sits at the bottom, so you can decide from there. |
| **The developer decides** | The agent's recommendation is shown but never preselected. Only you decide: with a click in the browser, or by answering in the agent's chat, which it confirms with you before closing the view. |
| **Answer in the view or the chat** | The agent waits on the view while you decide, wherever you go meanwhile. To talk to it in its chat, press Esc (it tells you so before waiting). In the chat, your decision is confirmed before the view closes; anything else is answered, each reply ending with a line saying the view is paused, and the agent goes back to it when you say "continue". No call waits longer than 45 seconds, under any client's tool-call limit. |
| **Your language** | The agent writes the view in the language you write to it in, and the page's own text follows (English and Spanish so far). See [Languages](languages.md). |
| **Stop task** | One button tells the agent to stop working on the task entirely. |
| **One-command setup** | `reasonboard setup` registers reasonBoard in the coding agents on your machine, after asking. Allowing its tools is a separate, optional question, and `reasonboard uninstall` removes both. See [Configuration](configuration.md#set-up-your-agents). |
| **Local and private** | Everything runs on `127.0.0.1`, behind a per-decision secret token and a strict security policy. |

## Documentation

| Page | Read it for |
|---|---|
| [How it works](how-it-works.md) | Architecture, the decision lifecycle, and a map of the source files |
| [Code tour](code-tour.md) | A roadmap to read the whole codebase in the order a developer meets it: install, first question, deep dives, the decision |
| [MCP tools](tools.md) | `get_block_catalog`, `request_decision`, `continue_decision`, `wait_decision` and `close_decision`: inputs, results, outcomes |
| [The decision view](decision-view.md) | Everything on the page and how to use it |
| [Discussion](discussion.md) | How questions, answers, revisions and cancelling work |
| [Deep dive](deep-dive.md) | The per-option deep-dive pages and what they show |
| [Languages](languages.md) | How the view follows the developer's language, and how to add one |
| [Security](security.md) | The security model and why each measure exists |
| [Configuration](configuration.md) | Installing, setting up your agents, allowing reasonBoard's tools, environment variables, limits |
| [Development](development.md) | Scripts, tests, the preview mode, debugging and troubleshooting |

## Quick start

```bash
npx reasonboard setup   # registers reasonBoard in your coding agents, after asking
```

Then, in a new session of your agent (Claude Code, Codex, Antigravity, Cursor…) inside one of your projects:

> I'm not sure whether to keep X or move to Y. What do you think?

An answer that compares engineering paths opens as a view by itself. To register it by hand, or in a client `setup`
doesn't cover (VS Code, Windsurf), see [Configuration](configuration.md#register-with-other-clients).

Want to try the page without an agent? In a [copy of the source](configuration.md#run-it-from-source), run `npm run preview`. A simulated agent answers your questions.
See [Development](development.md#preview-mode).

## Status

| Area | State |
|---|---|
| Decision schema, local server, browser handoff, view, discussion, deep dives | Done |
| Decision records (ADRs), written by the agent following the project's conventions | Done (see [Decision record](decision-view.md#decision-record)) |
| Structured tool output | Planned, not in the beta: tool results are plain text for now |
| The agent opens a view by itself when its answer compares engineering paths | Done (server instructions and the tool description; see [Configuration](configuration.md#when-the-agent-opens-a-view-by-itself)) |
| Setup in eight coding agents with one command (`reasonboard setup`), and out of them (`reasonboard uninstall`) | Done |
| Packaging for `npx` | Done |
