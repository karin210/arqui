# MCP tools

arqui exposes two tools. Both **block** until the developer does something, and both return the same kinds of
result.

## `request_decision`

Opens a decision in the developer's browser.

### Input

| Field | Required | Limits | Notes |
|---|---|---|---|
| `title` | yes | 1–120 chars | The question, e.g. "Global state: stay on zustand or move to jotai?" |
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

`topic` renames a topic marked *auto-named*. Topics the developer named themselves are never renamed.

The rules (all-or-nothing, answer every open question, cannot remove options) are in [Discussion](discussion.md).

## Results

Both tools return text for the agent. Structured output and an ADR are planned.

| Status | What the agent is told |
|---|---|
| `question` | The questions, each with its `threadId` and topic, inside `<developer-question>` tags, plus instructions to research and answer with `continue_decision` |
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
