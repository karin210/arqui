# MCP tools

arqui exposes two tools. Both **block** until the developer does something, and both return the same kinds of
result.

## `request_decision`

Opens a decision in the developer's browser.

### Input

| Field | Required | Limits | Notes |
|---|---|---|---|
| `title` | yes | 1–120 chars | The decision as a **sentence, not a question** (a trailing `?` is rejected), e.g. "Choose the global state approach: zustand or jotai" |
| `context` | yes | 1–4000 chars | Markdown: the problem, constraints and facts from the codebase |
| `options` | yes | 2–6 | See below. Include the status quo when it's a real option |
| `criteria` | no | ≤ 8 | Decision drivers to score the options against |
| `currentTopology` | no | | The architecture today (all nodes unchanged) |
| `recommendation` | no | | `{ optionId, rationale (≤ 600) }`: shown, never preselected |

**Option**

| Field | Limits | Notes |
|---|---|---|
| `id` | lowercase slug | e.g. `jotai`, `stay-zustand` |
| `name` | 1–60 chars | |
| `summary` | 1–400 chars | What choosing it means in practice |
| `pros`, `cons` | 1–8 each, ≤ 200 chars | |
| `effort`, `risk` | `low` / `medium` / `high` | |
| `reversibility` | `easy` / `moderate` / `hard` | |
| `scores` | ≤ 8 | `{ criterionId, score 1–5, note? (≤ 140) }` |
| `topology` | optional | The architecture **after** choosing this option |

**Criterion:** `{ id, name (≤ 60), weight 1–5 (default 3), description? (≤ 200) }`

**Topology:** `{ nodes (1–30), edges (≤ 60) }`

- Node: `{ id, label (≤ 60), kind, change }`
  - `kind`: one of `component`, `store`, `hook`, `service`, `module`, `library`, `external`, `data` (default `module`).
  - `change`: one of `unchanged`, `added`, `modified`, `removed` (default `unchanged`).
- Edge: `{ from, to, label? (≤ 40) }`

### Validation

The request is rejected before any browser opens if a cross-reference is broken: duplicate ids, a score that
points to an unknown criterion, an edge to a missing node, or a recommendation for an option that doesn't
exist. The agent gets an error that names each problem by path, for example
`recommendation.optionId: "redux" is not an option id`, so it can fix the payload and call again.

A full example is in [`examples/zustand-to-jotai.json`](../examples/zustand-to-jotai.json).

## `continue_decision`

Answers the developer's questions in an open decision, optionally revises the options, then waits again.
The agent calls it only after a result with status `question`.

| Field | Limits | Notes |
|---|---|---|
| `decisionId` | 16 hex chars | From the question result |
| `answers` | ≤ 12 | `{ threadId, answer (Markdown, ≤ 6000), topic? (≤ 60) }` |
| `revise.updateOptions` | ≤ 6 | Full replacements for **existing** options (same id) |
| `revise.addOptions` | ≤ 4 | **New** options (the total must stay ≤ 6) |
| `revise.recommendation` | | Only if the recommendation changed |
| `deepDives` | ≤ 6 | One entry per requested option: see [Deep dives](#deep-dives) |

`topic` renames a topic marked *auto-named*. Topics the developer named themselves are never renamed.

The rules (all-or-nothing, answer every open question, cannot remove options) are in [Discussion](discussion.md).

## Deep dives

When the developer clicks **Dive into**, the agent receives a deep-dive request and must send a `deepDives`
entry for that option. Every string is short, because the page renders everything graphically.

| Field | Limits | Notes |
|---|---|---|
| `optionId` | | Must match an option (including one added by a revision) |
| `benefits` | 1–6, ≤ 60 chars | Shown as chips |
| `impact` | 3–10 | `{ dimension (≤ 32), score −2..+2, note (≤ 110) }`: scalability, security, performance, maintainability, debugging, UX/UI, plus anything critical for the project. Each rates the project after adopting the option, not a library it brings in: maintainability is how easy the project's own code is to change and keep working; package health goes in `risks` |
| `dataFlow` | optional | `{ caption?, graph }`: only if the option changes how data moves |
| `mentalModel` | optional | `{ caption?, graph }`: only if it changes the concepts developers work with |
| `uiChanges` | **required** | `true` only if users would see or do something different. Internal changes (state, backend, infrastructure) are `false` |
| `wireframes` | **1–3 if `uiChanges`, else none** | `{ screen, note?, before?, after }`: **examples only**, each screen 1–10 blocks. The schema rejects wireframes when `uiChanges` is false, and requires at least one when it's true |
| `fileChanges` | **≤ 4** | `{ path, status, from?, hunks?, content?, note? }`: the **main** files the option touches. `status` is `new`, `edited`, `moved`, `moved-edited` or `removed`. Paths are relative to the project root with forward slashes, and `..` is rejected. `from` is required for moved files. **Edited and moved-edited** files take `hunks` (see below). **New** files take `content`: only the main part, ≤ 80 lines. Moved and removed files take neither. **Never send the current version:** arqui reads it from disk |
| `hunks` | 1–3 per file | `{ startLine, endLine, label?, content }`: lines `startLine..endLine` (1-based, inclusive) of the **current** file (of `from` when moved) become `content` (≤ 60 lines; `""` deletes them). `endLine = startLine − 1` inserts without replacing. Hunks must be in file order and must not overlap. Use the real line numbers you read |
| `journeys` | ≤ 6 | `{ feature, summary?, steps (2–12) }`; a step is `{ label, actor: user/system, change, note? }` |
| `roadmap` | ≤ 8 | `{ phase, weeks (0.5–52) }` in order |
| `risks` | ≤ 8 | `{ risk, likelihood, impact (low/medium/high), mitigation? }` |
| `codeImpact` | ≤ 10 | `{ area, size: small/medium/large, files? }` |

A **graph** is `{ nodes (1–24), edges (≤ 40) }`. Nodes are the same as topology nodes. Edges add
`change` (`added` / `removed` / …) because there's no "today" graph to compare with. Wireframe blocks are
`{ kind, label, change }`, with `kind` one of header, nav, text, input, button, list, card, image, tabs,
form, toast, modal.

## Results

Both tools return text for the agent. Structured output and an ADR are planned.

| Status | What the agent is told |
|---|---|
| `question` | The questions (each with its `threadId` and topic, inside `<developer-question>` tags) and/or the requested deep dives, plus instructions for answering with `continue_decision` |
| `decided` | The chosen option, the developer's rationale, and how many discussion topics were held |
| `cancelled` | No decision was made: ask the developer in chat, do not assume an option |
| `stopped` | Stop working on the task, do not make the changes, do not retry, end the turn |
| `aborted` | The call was cancelled before the developer answered |
| `timeout` | Only with `ARQUI_TIMEOUT_MS`: no decision was made |

Errors come back with `isError: true` and a message the agent can act on, for example an unknown
`decisionId`, an invalid revision, or "answer the open questions first".

## Progress notifications

If the client sends a `progressToken`, arqui sends `notifications/progress`:

- The first one contains the decision URL, as a fallback if the browser didn't open.
- After that, a heartbeat every 15 seconds while the agent waits.
