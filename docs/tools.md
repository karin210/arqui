# MCP tools

reasonBoard exposes five tools. `request_decision` opens the view and returns its link at once, for the agent to write
in its chat. `wait_decision` and `continue_decision` **wait** while the developer is in the view, and all three return
the same kinds of result. `close_decision` records an answer
the developer gave in the agent's chat. `get_block_catalog` returns the block formats right away.

A wait is short. It ends after about 45 seconds with "still waiting" (the agent calls `wait_decision` again,
which keeps every call under a client's tool-call timeout: Codex's default is 60 seconds). Leaving the view
doesn't end it (unless `REASONBOARD_AWAY_GRACE_MS` is set): to talk to the agent in its chat, the developer presses
Esc, which the agent tells them before it starts waiting. After that it answers in the chat, ending each
reply with a line saying the view is paused, until they say "continue". See
[Answering in the chat](discussion.md#answering-in-the-chat).

Every tool is annotated as non-destructive and closed-world, and all but `close_decision` as read-only, for
clients that decide by that whether to ask first. Many ask anyway: see
[Allow reasonBoard's tools once](configuration.md#allow-reasonboards-tools-once).

## `get_block_catalog`

No input. Returns the formats of every block kind, hints on which blocks suit which kind of decision, and how
to compose the decision page's `overview` and the deep dives (about 1,700 tokens). The agent calls it once,
before `request_decision`, when the decision deserves more than the option cards, the criteria matrix and the
diagram. Keeping the formats out of the other tools' schemas keeps them out of the agent's context on every
turn. If the agent fetched the catalog in the last 30 minutes, the first deep-dive request of the decision
points back to it instead of repeating it.

## `request_decision`

Opens a decision in the developer's browser. The agent calls it by itself whenever its answer would compare
two or more engineering paths at more than a few short paragraphs (if it would write a table, or pros and
cons for each option); short, single-path answers stay in the chat. The server's MCP `instructions` say the
same. See [When the agent opens a view by itself](configuration.md#when-the-agent-opens-a-view-by-itself).

### Input

| Field | Required | Limits | Notes |
|---|---|---|---|
| `title` | yes | 1–120 chars | The decision as a **sentence, not a question** (a trailing `?` is rejected), e.g. "Choose the repository layout: monorepo or split" |
| `language` | no | language code, ≤ 35 chars | The language the developer writes in (`es`, `pt-BR`). The agent writes the view in it, and the page's own text follows when there is a catalog for it, else it's in English. Default: English. See [Languages](languages.md) |
| `context` | yes | 1–2000 chars | Markdown: the problem, constraints and facts from the codebase |
| `options` | yes | 2–6 | See below. Include the status quo when it's a real option |
| `criteria` | no | ≤ 8 | Decision drivers to score the options against |
| `topologyTitle` | no | ≤ 40 chars | What the diagram shows, e.g. "Service topology", "CI pipeline", "Module dependencies". Default: "Architecture" |
| `currentTopology` | no | | The diagram as it is today |
| `overview` | no | ≤ 6 sections, ≤ 8 blocks | The decision page's visual sections, shown below the option cards, composed for this decision: see below |
| `recommendation` | no | | `{ optionId, rationale (≤ 400) }`: shown, never preselected |
| `projectRoot` | yes | absolute path, ≤ 500 chars | The project the agent researched: its working directory, or the folder the developer named if that's another repo. Deep dives read its file tree and current files, editor links open its files, and `files` paths are relative to it. It must be an existing folder, and not a drive root or the home folder itself. Required, so reasonBoard and the agent always look at the same project |

reasonBoard works for any area of software engineering, not only web apps: the diagram can be services, a CI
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

reasonBoard builds the full graph for the page and marks each node added, modified, removed or unchanged. Without
`currentTopology`, `nodes` and `edges` are the whole graph. Sending changes instead of a full copy of today's
graph per option keeps the payload small: in a real session, the diagrams were 42% of the request.

**Overview:** sections that best compare **these** options, most important first, built from the
[block kinds](#block-kinds) (all but `files`, which is for deep dives).

```json
[
  { "title": "Before you start", "placement": "before", "blocks": [
    { "kind": "text", "data": { "tone": "warning", "markdown": "- Stop hand-editing ..." } } ] },
  { "title": "How the code is organised", "blocks": [
    { "kind": "tree", "perOption": { "today": { "items": [] }, "monorepo": { "items": [] } } } ] },
  { "title": "Repositories and CI", "blocks": [{ "kind": "diagram" }] },
  { "title": "A change to an endpoint", "blocks": [{ "kind": "sequence", "perOption": { "split-codegen": {}, "monorepo": {} } }] },
  { "title": "How they score", "blocks": [{ "kind": "comparison" }] }
]
```

- Each section has 1–3 blocks; 2–3 are shown side by side.
- A block is `{ kind, title?, data }` for **one block for all options** (a cost chart with a series per
  option, a note), or `{ kind, title?, perOption }` for **one per option, shown as tabs**. The keys of
  `perOption` are option ids, plus `"today"` for the current state. The tabs follow the option the
  developer selects.
- Two **built-ins** can be placed, each alone in its section: `{ "kind": "comparison" }` (the criteria
  matrix) and `{ "kind": "diagram" }` (the topology). The section title becomes their heading. A comparison
  that isn't placed comes after the agent's sections. A diagram that isn't placed is shown only when the agent sent
  no section below the cards: it leads with the visual for what you need to understand to choose. How data moves (state, caching,
  events): a graph per option, following the same action. What it's like to write: code per option, never setup code. How much: numbers.
- Sections go **below the option cards**. A section with `"placement": "before"` goes **above** them: it
  is for what applies whatever the developer picks (prerequisites, setup, warnings), so its blocks use
  `data` only (no `perOption`) and it can't hold a built-in. Comparisons always come after the cards. The
  page labels it **Applies to every option** above its title, so the title can say what the section is
  ("Before you start", "Prerequisites") and the text doesn't need to open with "whatever you choose".
- Without `overview`, the page shows the comparison and, if the agent sent one, the diagram.

### Validation

The request is rejected before any browser opens if a cross-reference is broken: duplicate ids, a score that
points to an unknown criterion, an edge to a missing node, removing a node or edge that isn't in today's
diagram, a recommendation for an option that doesn't exist, or an overview block whose data doesn't fit its
kind (the error then includes the expected format). The agent gets an error that names each problem by path, for example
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
| `revise.overview` | | Replaces the decision page's overview |
| `revise.addOverview` | | Sections added at the end of the overview; what's there stays. For new UI asked for on the decision page |
| `deepDives` | ≤ 6 | One page per requested option: see [Deep dives](#deep-dives) |
| `suggestedQuestions` | ≤ 4 | `{ requestId, questions (1–2, ≤ 160 chars each) }`: questions the developer might ask about what they pointed at with the context picker. Sent first, without research |

`topic` renames a topic marked *auto-named*. Topics the developer named themselves are never renamed.

The rules (all-or-nothing, answer every open question, cannot remove options) are in [Discussion](discussion.md).

## `wait_decision`

Keeps waiting on an open decision. Input: `{ decisionId }`. The agent calls it after a `waiting` result, and
when the developer says "continue" (or asks to go back to the view) after Esc, a message in its chat or an
`away` result. Anything else they write is answered without waiting, ending with a line saying the view is
paused; their decision: it asks and calls `close_decision` instead. A choice made in
the view meanwhile, and questions asked there, come back at once. If a question it already received is still unanswered, it gets a reminder instead of a wait.

## `close_decision`

Records a decision the developer made in the agent's chat instead of the view, and closes the view. The
agent asks first ("Close the decision view and go with *X*?") and calls it only after the developer says yes.

| Field | Limits | Notes |
|---|---|---|
| `decisionId` | 16 hex chars | |
| `optionId` | an option id | The developer's choice. Exactly one of `optionId` and `declined` |
| `declined` | `true` | The developer declined to choose any option |
| `developerWords` | 1–500 chars | Their chat messages that made the choice and confirmed it, quoted. Kept with the outcome |
| `rationale` | ≤ 2000 chars | Their reasons, in their own words, if they gave any |

The first outcome wins: if the developer already clicked in the view, the result says so and nothing
changes. The view then shows **Decided in the terminal: *X***.

## Deep dives

When the developer clicks **Dive into**, the agent receives a deep-dive request. A deep-dive page is
**composed by the agent for that option**: a question about adopting a library and one about a monorepo get
different pages, and so can two options of the same decision. Each `deepDives` entry is the page:

```json
{ "optionId": "monorepo",
  "benefits": ["One PR per feature"],
  "sections": [
    { "title": "Repository layout", "blocks": [{ "kind": "tree", "data": { "items": [{ "path": "apps/web", "change": "added" }] } }] },
    { "title": "Pipeline", "blocks": [
      { "kind": "graph", "title": "CI and deploys", "data": { "nodes": [], "edges": [] } },
      { "kind": "metrics", "data": [{ "label": "CI time", "unit": "min", "today": 11, "after": 7, "better": "lower" }] }
    ] }
  ] }
```

- `benefits`: 1–6 chips, ≤ 60 chars. Required in the first part (see below).
- `sections`: 1–8, most important first. The first section leads the page.
- 1–3 blocks per section; 2–3 are shown side by side. At most 12 blocks in total, and one `files` block.
  The option's pros, cons and scores, which the page shows by itself, don't count.
- `add`: `true` adds these sections at the end of a deep dive already shown, instead of replacing it
  (benefits optional): for new UI the developer asks for on that deep dive. The limits count the whole page.
- `more`: `true` when more sections follow. The agent is asked to send **one short section with a
  single block** right away, from what it already knows (`"more": true`), then to read the code and send the rest in
  one more call without `more`. Each part adds its sections
  after the earlier ones, and the limits above count the whole page. A call with a part returns at once
  with a reminder of what's still to send (`sectionsSent`), so the agent carries on; the page shows the
  part right away (dive status `partial`).
- Each block is `{ kind, title?, data }`, and `data` is validated against its kind. Errors name the section,
  the block, its kind and the path, for example
  `deepDives[0].sections[1].blocks[0] (graph).data.edges.0.to: "zzz" is not a node id`, followed by the
  format of that kind, so the agent can fix it without looking anything up.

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
| `timeline` | Phases in order, no durations | Order of the work |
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
`edited`, `moved`, `moved-edited` or `removed`. Paths are relative to the decision's project root (`projectRoot`) with forward slashes,
and `..` is rejected. `from` is required for moved files. **Edited and moved-edited** files take `hunks`:
`{ startLine, endLine, label?, content }`, 1–3 per file, where lines `startLine..endLine` (1-based, inclusive)
of the **current** file become `content` (≤ 60 lines; `""` deletes them). `endLine = startLine − 1` inserts
without replacing. Hunks must be in file order and must not overlap. **New** files take `content`: only the
main part, ≤ 80 lines. **Never send the current version:** reasonBoard reads it from disk.

## Token budget

Every token in the tool schemas is in the agent's context on every turn while reasonBoard is connected, so:

- **Schema descriptions are one line.** Detailed guidance travels in the `question` results, only when it's
  needed.
- **The block catalog is a separate tool,** `get_block_catalog`, called only when the agent composes pages.
  If it wasn't called recently, the catalog comes with the first deep-dive request of a decision instead.
  Later requests point back to it, reminders repeat none of it, and a validation error carries the format
  of the kind that failed.
- **Option diagrams are changes** to today's, and **revisions are patches**, so the agent writes less.
- **The tool descriptions ask for narrow research**: grep and read only the code the decision touches.

## No time estimates

The agent is told, in the tool descriptions, the catalog and every question and deep-dive request, never
to estimate how long the work takes: no hours, days, weeks, sprints or dates, in answers or on the pages.
`effort` is a relative size (low / medium / high), and the `timeline` block is an order of phases with no
durations. Measured durations, like build time or latency in `metrics`, are fine.

The tools' schemas and descriptions together take about 5,000 tokens (about 4,100 before `wait_decision`,
`close_decision`, `suggestedQuestions` and the "when to use it" rule); before these changes, the schemas
alone took about 6,400. The server instructions add about 300 (about 200 before the rule that every reply
ends with a line saying the view is paused, while the agent isn't waiting on it).

## Results

`request_decision`, `continue_decision`, `wait_decision` and `close_decision` return text for the agent.
Structured output is planned.

| Status | What the agent is told |
|---|---|
| `question` | The questions (each with its `threadId` and topic, inside `<developer-question>` tags, followed by what its `Reference: #N` lines point at, in `<pointed ref="#N">` tags), the requested deep dives and/or the picks to suggest questions for (each with its `requestId`, inside `<pointed>` tags), plus instructions for answering with `continue_decision` |
| `waiting` | From `request_decision`, always first unless something already happened: the view is open; write its link in the chat, then call `wait_decision`. After that: the developer is still in the view: call `wait_decision`, unless they wrote in chat meanwhile (then the view is paused: see `away`) |
| `away` | The developer never looked at the view (the result then carries the link), or left it with `REASONBOARD_AWAY_GRACE_MS` set. End the turn with the paused line; when they write: "continue" → `wait_decision`; their decision → ask before `close_decision`; anything else → answer it, end with the paused line, don't wait |
| `decided` | The chosen option, the developer's reason if they gave one (in the bar or in chat, inside `<developer-reason>` tags), how many discussion topics were held, and how to [record the decision](decision-view.md#decision-record) in the project, with the chosen option's pros, cons and main criteria as the view last showed them (`src/record.ts`), or that the developer turned the record off. Last, to [ask before building](decision-view.md#before-building) if the choice changes the project. A choice made in the view: start the reply with one line saying it got it and the view is closed. A choice made in chat says so |
| `cancelled` | The developer declined in chat (`close_decision` with `declined`). No decision was made: ask them how to proceed, do not assume an option |
| `stopped` | Stop working on the task, do not make the changes, do not retry; say in one line that it stopped and the view is closed, then end the turn |
| `timeout` | Only with `REASONBOARD_TIMEOUT_MS`: no decision was made |

Cancelling the agent's call (Esc) no longer ends the decision: the view stays open, and a click there is
picked up by the next `wait_decision`.

Errors come back with `isError: true` and a message the agent can act on, for example an unknown
`decisionId`, an invalid revision, or "answer the open questions first".

## Progress notifications

If the client sends a `progressToken`, reasonBoard sends `notifications/progress`:

- The first one contains the decision URL, as a fallback if the browser didn't open.
- After that, a heartbeat every 15 seconds while the agent waits, with the URL too.
