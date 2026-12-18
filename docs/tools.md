# MCP tools

arqui exposes two tools. Both **block** until the developer does something, and both return the same kinds of
result.

## `request_decision`

Opens a decision in the developer's browser.

### Input

| Field | Required | Limits | Notes |
|---|---|---|---|
| `title` | yes | 1–120 chars | The decision as a **sentence, not a question** (a trailing `?` is rejected), e.g. "Choose the repository layout: monorepo or split" |
| `context` | yes | 1–2000 chars | Markdown: the problem, constraints and facts from the codebase |
| `options` | yes | 2–6 | See below. Include the status quo when it's a real option |
| `criteria` | no | ≤ 8 | Decision drivers to score the options against |
| `topologyTitle` | no | ≤ 40 chars | What the diagram shows, e.g. "Service topology", "CI pipeline", "Module dependencies". Default: "Architecture" |
| `currentTopology` | no | | The diagram as it is today |
| `recommendation` | no | | `{ optionId, rationale (≤ 400) }`: shown, never preselected |

arqui works for any area of software engineering, not only web apps: the diagram can be services, a CI
pipeline, firmware tasks, a data pipeline… and the [deep dives](#deep-dives) are composed from generic blocks.

**Option**

| Field | Limits | Notes |
|---|---|---|
| `id` | lowercase slug | e.g. `jotai`, `stay-zustand` |
| `name` | 1–60 chars | |
| `summary` | 1–300 chars | What choosing it means in practice |
| `pros`, `cons` | 1–6 each, ≤ 140 chars | |
| `effort`, `risk` | `low` / `medium` / `high` | |
| `reversibility` | `easy` / `moderate` / `hard` | |
| `scores` | ≤ 8 | `{ criterionId, score 1–5, note? (≤ 100) }` |
| `topology` | optional | How the diagram **changes** with this option (below) |

**Criterion:** `{ id, name (≤ 48), weight 1–5 (default 3), description? (≤ 120) }`

**Today's diagram (`currentTopology`):** `{ nodes (1–30), edges (≤ 60) }`

- Node: `{ id, label (≤ 48), kind }`. `kind` is a short free word shown on the box (`service`, `db`,
  `queue`, `lib`, `job`, `device`…, default `module`). `external` gets rounded corners.
- Edge: `{ from, to, label? (≤ 32) }`

**An option's diagram (`topology`) lists only what changes** compared with today:

| Field | Meaning |
|---|---|
| `nodes` | New nodes, or changed ones (same id as today) |
| `edges` | New connections |
| `removeNodes` | Ids of today's nodes that go away (their connections go with them) |
| `removeEdges` | `{ from, to }` of today's connections that go away |

arqui builds the full graph for the page and marks each node added, modified, removed or unchanged. Without
`currentTopology`, `nodes` and `edges` are the whole graph. Sending changes instead of a full copy of today's
graph per option keeps the payload small: in a real session, the diagrams were 42% of the request.

### Validation

The request is rejected before any browser opens if a cross-reference is broken: duplicate ids, a score that
points to an unknown criterion, an edge to a missing node, removing a node or edge that isn't in today's
diagram, or a recommendation for an option that doesn't exist. The agent gets an error that names each problem by path, for example
`recommendation.optionId: "redux" is not an option id`, so it can fix the payload and call again.

Full examples: [`examples/zustand-to-jotai.json`](../examples/zustand-to-jotai.json) (frontend state) and
[`examples/monorepo-vs-split.json`](../examples/monorepo-vs-split.json) (repositories and CI).

## `continue_decision`

Answers the developer's questions in an open decision, optionally revises the options, then waits again.
The agent calls it only after a result with status `question`.

| Field | Limits | Notes |
|---|---|---|
| `decisionId` | 16 hex chars | From the question result |
| `answers` | ≤ 12 | `{ threadId, answer (Markdown, ≤ 4000), topic? (≤ 60) }` |
| `revise.updateOptions` | ≤ 6 | **Patches** for existing options: `{ id, …only the fields that change }` |
| `revise.addOptions` | ≤ 4 | **New** options (the total must stay ≤ 6) |
| `revise.recommendation` | | Only if the recommendation changed |
| `diveLayout` | | The deep-dive page layout, once per decision: see [Deep dives](#deep-dives) |
| `deepDives` | ≤ 6 | One entry per requested option |

`topic` renames a topic marked *auto-named*. Topics the developer named themselves are never renamed.

The rules (all-or-nothing, answer every open question, cannot remove options) are in [Discussion](discussion.md).

## Deep dives

When the developer clicks **Dive into**, the agent receives a deep-dive request. A deep-dive page is
**composed from blocks the agent chooses**, so a question about adopting a library and one about a monorepo
get different pages, with different diagrams and a different order.

**1. `diveLayout`, once per decision.** It's reused for every option, so the pages of different options can be
compared side by side.

```json
{ "sections": [
  { "title": "Repository layout", "blocks": [{ "id": "repo", "kind": "tree" }] },
  { "title": "Pipeline", "blocks": [{ "id": "ci", "kind": "graph", "title": "CI and deploys" }, { "id": "speed", "kind": "metrics" }] }
] }
```

- 1–8 sections, most important first. The first section leads the page.
- 1–3 blocks per section; 2–3 are shown side by side. At most 12 blocks in total, and one `files` block.
- Sending a new layout replaces it. Blocks no longer in it are hidden on pages already delivered.

**2. `deepDives`, one entry per option:** `{ optionId, benefits (1–6 chips, ≤ 60 chars), blocks: { <block id>: data } }`.
Leave a block out when it doesn't apply to that option. Each block is validated against its kind, and errors
name the block, its kind and the path, for example `deepDives[0].blocks.ci (graph).edges.0.to: "zzz" is not a node id`.

### Block kinds

Blocks are named after the **shape** of their data, not a topic, so they cover any area.

| Kind | Shows | Typical uses |
|---|---|---|
| `impact` | Diverging bars −2..+2 per dimension, one line each | Trade-offs. Rates the **project** after adopting the option, not a library it pulls in |
| `metrics` | Numbers today vs with this option, with the change | Latency, cost, build time, bundle/binary size, memory |
| `chart` | Grouped bars, 1–3 series | Cost at scale, throughput by load |
| `graph` | Boxes and arrows with changes marked | Data flow, dependencies, pipelines, deployment, state machines |
| `tree` | A hierarchy from slash paths | Repo layout, module tree, resources, config |
| `sequence` | Participants and messages over time | Request paths, auth, protocols, hand-offs |
| `entities` | Entity cards with fields, and relations | DB schemas, events, payloads, API resources |
| `table` | A table | Endpoints, compatibility, ownership, config |
| `timeline` | Phases sized by effort | Implementation plan |
| `risks` | Likelihood × impact matrix and mitigations | Risks, including the health of anything pulled in |
| `files` | Today's files from disk next to the agent's changes | The main files that change (≤ 4) |
| `code` | An illustrative snippet, optionally before/after | API usage, config, queries |
| `wireframes` | 1–3 example screens, before/after | Only when users would see something different |
| `steps` | Ordered flows, one tab each | User journeys, runbooks, release procedures |
| `areas` | Which parts of the codebase change, and how much | Code impact |
| `text` | A short note | Anything that fits no other block |

The data format of each kind is in [`src/blocks.ts`](../src/blocks.ts). The agent gets it in the question
result, not in the tool schema (see [Token budget](#token-budget)).

**`files` in detail:** `[{ path, status, from?, hunks?, content?, note? }]`, at most 4. `status` is `new`,
`edited`, `moved`, `moved-edited` or `removed`. Paths are relative to the project root with forward slashes,
and `..` is rejected. `from` is required for moved files. **Edited and moved-edited** files take `hunks`:
`{ startLine, endLine, label?, content }`, 1–3 per file, where lines `startLine..endLine` (1-based, inclusive)
of the **current** file become `content` (≤ 60 lines; `""` deletes them). `endLine = startLine − 1` inserts
without replacing. Hunks must be in file order and must not overlap. **New** files take `content`: only the
main part, ≤ 80 lines. **Never send the current version:** arqui reads it from disk.

## Token budget

Every token in the tool schemas is in the agent's context on every turn while arqui is connected, so:

- **Schema descriptions are one line.** Detailed guidance travels in the `question` results, only when it's
  needed.
- **The block catalog is sent once,** with the first deep-dive request of a decision (about 1,400 tokens).
  Later requests get the specs of the layout's block kinds only, and reminders repeat none of it.
- **Option diagrams are changes** to today's, and **revisions are patches**, so the agent writes less.
- **The tool descriptions ask for narrow research**: grep and read only the code the decision touches.

The two tool schemas together went from about 6,400 to about 3,300 tokens.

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
