# Code tour: arqui, following the developer's journey

A reading roadmap for the whole codebase, in the order things happen to a developer: install and connect
the server, the agent calls it, the page opens, the first question, answers, deep dives, the choice, and
the clean-up. Each stop lists **what to read** (file and line), **what happens**, and a **check** you can
run to see it for yourself.

Line numbers match the code as of this tour's last update; they drift as the code changes, so search for the function name if
a line doesn't match. For the big picture first, read [How it works](how-it-works.md).

## The map

```
Agent (Claude Code, OpenCode)                 Browser tabs
   │ JSON-RPC over stdin/stdout                  │ HTTP on 127.0.0.1:<random port>
   ▼                                             ▼
src/index.ts  ── tools ──►  src/handoff.ts ──► src/http.ts ──► ui/index.html + ui/app.js   (decision page)
                                 │                 │           ui/dive.html  + ui/dive.js  (deep dives)
                                 ▼                 ▼           ui/panel.js  (discussion, every page)
                            src/store.ts ◄─────────┘           ui/blocks.js (block renderers)
                     (decisions, threads, dives)               ui/shared.js (DOM, API, diagrams, links)
                                                               ui/export.js (sections as images)
                                                               ui/picker.js (point at the page, quote it)
   validation: src/schema.ts, src/blocks.ts, src/common.ts
   project access: src/files.ts · editor choice: src/editor.ts · browser: src/open.ts
```

| Folder | Role |
|---|---|
| `src/` | The MCP server, TypeScript, compiled to `dist/` by `npm run build` |
| `ui/` | The pages: plain HTML, CSS and JavaScript modules, no build step, no framework |
| `scripts/` | Tests, the preview mode and a manual tool caller |
| `examples/` | Two complete `request_decision` payloads |

---

## Stage 1: installing and connecting

**The developer** runs `npm install && npm run build`, registers arqui in their agent, and starts a session.

| Read | What happens |
|---|---|
| [`package.json`](../package.json) | Two dependencies only: the MCP server SDK and zod. `build` runs `tsc`; `bin` points at `dist/index.js` |
| [`tsconfig.json`](../tsconfig.json) | Compiles `src/` to `dist/` as ES modules |
| [Configuration](configuration.md) | `claude mcp add … node /abs/path/dist/index.js`. OpenCode does the same in `opencode.jsonc` (`"command": ["node", ".../dist/index.js"]`) |
| [`src/index.ts:205`](../src/index.ts#L205) | `serveStdio(createServer)`: the agent starts arqui as a child process and talks JSON-RPC over stdin/stdout |
| [`src/index.ts:11`](../src/index.ts#L11) | Why there's never a `console.log`: stdout **is** the protocol. Logs go to stderr |
| [`src/index.ts:39`](../src/index.ts#L39) | `createServer()` registers the three tools: `get_block_catalog` (L42), `request_decision` (L56), `continue_decision` (L83) |
| [`src/schema.ts:119`](../src/schema.ts#L119), [`src/schema.ts:199`](../src/schema.ts#L199) | The zod schemas passed as `inputSchema`. The SDK turns them into the JSON Schema the agent sees in `tools/list`, so their `.describe()` texts are instructions the agent reads on every turn |

**Things to notice**
- Nothing listens on the network yet. The HTTP server starts only with the first decision (stage 3).
- The tool descriptions are written to be short: see [Token budget](tools.md#token-budget).

**Check:** `node scripts/call.mjs --list` starts the server, does the MCP handshake and prints the three
tools with their schemas ([`scripts/call.mjs`](../scripts/call.mjs)).

---

## Stage 2: the agent decides to ask

**The developer** asks the agent something like "should we use jotai here?". The agent researches the
code and decides to hand the decision over.

| Read | What happens |
|---|---|
| [`src/index.ts:56`](../src/index.ts#L56) | The `request_decision` description: when to use it, research narrowly, diagrams as changes, no time estimates |
| [`src/index.ts:42`](../src/index.ts#L42) | `get_block_catalog`: the agent calls it first when it wants to compose the page. It records the time (`catalogFetchedAt`, L37) |
| [`src/blocks.ts:432`](../src/blocks.ts#L432) | `fullCatalogText()`: what the catalog returns, the overview rules, the deep-dive format, hints and every block format |
| [`src/blocks.ts:86`](../src/blocks.ts#L86) | `BLOCKS`: the 16 block kinds. Each has a zod `schema` (to validate) and a `spec` (what the agent is told) |
| [`src/blocks.ts:409`](../src/blocks.ts#L409) | `ARCHETYPES`: which blocks suit which kind of decision |
| [`src/blocks.ts:270`](../src/blocks.ts#L270) | `NO_TIME_ESTIMATES`: the rule repeated wherever the agent writes content |

**Check:** `echo {} > empty.json && node scripts/call.mjs empty.json get_block_catalog` prints the catalog.

---

## Stage 3: `request_decision` arrives and the page opens

**The agent** sends options, pros/cons, scores, a diagram and maybe an overview. **The developer** sees a
browser tab open.

### 3a. Validation, before anything opens

| Read | What happens |
|---|---|
| [`src/schema.ts:58`](../src/schema.ts#L58) | `OptionFields`: an option. `topology` is a **change** to today's diagram (`TopologyChange`, L36) |
| [`src/schema.ts:119`](../src/schema.ts#L119) | `DecisionRequest` and its `superRefine`: unique ids, scores pointing at real criteria, the recommendation pointing at a real option |
| [`src/schema.ts:86`](../src/schema.ts#L86) | `checkTopologies`: every option's changes must make sense against `currentTopology` |
| [`src/blocks.ts:362`](../src/blocks.ts#L362) | `checkOverview`: overview blocks, per-option keys, the built-ins, and each block's data against its kind (errors carry the expected format) |
| [`src/common.ts`](../src/common.ts) | Shared pieces: `Id`, `Change`, `checkGraph`, `RelPath`, `formatIssues` |

If anything is wrong the SDK returns the zod issues to the agent and **nothing opens**.

### 3b. Registering the decision and opening the browser

| Read | What happens |
|---|---|
| [`src/index.ts:70`](../src/index.ts#L70) | The handler. Marks the catalog as already sent if it was fetched in the last 30 minutes (`onReady`) |
| [`src/index.ts:22`](../src/index.ts#L22) | `waitOptions`: the abort signal (Esc in the agent) and MCP progress notifications |
| [`src/handoff.ts:59`](../src/handoff.ts#L59) | `runDecision`: create the decision, build the URL, open the browser, report the URL, wait |
| [`src/store.ts:91`](../src/store.ts#L91) | `createPending`: a random 16-hex id (the URL) and a 192-bit token (the secret). Kept in memory only (`pending`, L89) |
| [`src/http.ts:49`](../src/http.ts#L49), [`:31`](../src/http.ts#L31), [`:63`](../src/http.ts#L63) | `getOrigin` → `ensureServer` → `start`: the HTTP server starts lazily on `127.0.0.1`, port 0 (the OS picks one), `unref()` so it never keeps the process alive |
| [`src/open.ts:6`](../src/open.ts#L6) | `tryOpenBrowser`: no shell, best effort. That's why the URL is also sent as a progress message |

### 3c. The agent blocks

| Read | What happens |
|---|---|
| [`src/handoff.ts:42`](../src/handoff.ts#L42) | `waitWithProgress`: a heartbeat every 15 s, then wait |
| [`src/store.ts:302`](../src/store.ts#L302) | `waitForNext`: returns queued questions right away, otherwise stores a `waiter` callback and returns a Promise. **The agent's tool call is that Promise.** Abort → outcome `aborted` |
| [`src/store.ts:17`](../src/store.ts#L17), [`:34`](../src/store.ts#L34) | What can end the wait: an `Outcome` (decided, cancelled, stopped, timeout, aborted) or a `QuestionResult` |

**Check:** `npm run preview` does this without an agent ([`scripts/preview.mjs`](../scripts/preview.mjs)):
same `runDecision`, then a simulated agent.

---

## Stage 4: the developer reads the decision page

| Read | What happens |
|---|---|
| [`src/http.ts:114`](../src/http.ts#L114) | `handle`: the Host check (anti DNS-rebinding, L116), then routing |
| [`src/http.ts:131`](../src/http.ts#L131) | `/d/<id>?t=<token>`: the page, only with the right token, with a strict CSP (L110) |
| [`src/http.ts:94`](../src/http.ts#L94) | UI files are read **once** at startup (so the page always matches the server's code), and only by exact name (`ASSET_ROUTE`, L107) |
| [`ui/index.html`](../ui/index.html) | The page skeleton: intro with the recommendation beside it, `#preface` (overview sections with placement "before"), the options, `#overview` (with the matrix and the diagram), the decision bar |
| [`ui/shared.js:33`](../ui/shared.js#L33) | `api()`: every request carries the token in the `x-arqui-token` header |
| [`ui/app.js:42`](../ui/app.js#L42) | `boot`: fetch the snapshot, mount the panel, render, start polling |
| [`src/http.ts:156`](../src/http.ts#L156) → [`src/store.ts:439`](../src/store.ts#L439) | `GET /api/decisions/<id>` returns `snapshot()`. `?v=` returns `{ unchanged: true }` when nothing changed |
| [`src/store.ts:462`](../src/store.ts#L462) → [`src/schema.ts:244`](../src/schema.ts#L244) | `pageRequest` expands each option's diagram changes into a full graph (`expandTopology`) and applies block defaults |
| [`ui/app.js:81`](../ui/app.js#L81) | `applySnapshot`: re-renders only what changed |
| [`ui/app.js:119`](../ui/app.js#L119) | `renderDecision`: recommendation (L146), cards (L167), overview (L356), matrix (L300), diagram tabs (L435) |
| [`ui/app.js:356`](../ui/app.js#L356), [`:399`](../ui/app.js#L399) | The composed overview: the agent's sections, per-option tabs, and the matrix and diagram moved into place |
| [`ui/blocks.js:9`](../ui/blocks.js#L9), [`:30`](../ui/blocks.js#L30) | `RENDER` and `renderBlock`: one renderer per block kind, shared with the deep dives |
| [`ui/shared.js:156`](../ui/shared.js#L156), [`:288`](../ui/shared.js#L288) | `diagram` and `layout`: the in-house layered graph layout and the edge diff against today |
| [`ui/app.js:478`](../ui/app.js#L478) | Diagram zoom: buttons, Ctrl+wheel, drag to pan |
| [`ui/export.js:14`](../ui/export.js#L14) | `enableExport`: Copy as image / Download PNG on every section; `layout` (L125) measures a clone off screen, `render` (L97) draws it from an SVG `<foreignObject>` onto a canvas |
| [`ui/app.js:692`](../ui/app.js#L692) | `startPolling`: every 2 s. Three failures in a row = the server is gone |

### Links that open the developer's editor

| Read | What happens |
|---|---|
| [`ui/shared.js:552`](../ui/shared.js#L552) | `enhanceRefs`: turns real file paths and defined symbols into editor links. Only **real** ones: checked against the file list |
| [`src/http.ts:167`](../src/http.ts#L167) → [`src/files.ts:41`](../src/files.ts#L41) | `/tree`: the project's file names (skips `node_modules`, `.git`…) |
| [`src/http.ts:221`](../src/http.ts#L221) → [`src/files.ts:133`](../src/files.ts#L133) | `/resolve`: where a symbol is **defined**, across languages |
| [`src/editor.ts:19`](../src/editor.ts#L19) | Which editor: the picker, then `ARQUI_EDITOR`, then detection (L27), then VS Code |
| [`ui/shared.js:612`](../ui/shared.js#L612) | The "Open in" picker, shown only while the page has a link to open |

**Things to notice**
- Every string on the page was written by an LLM that read arbitrary code. Rendering uses text nodes only
  (`h()` in [`ui/shared.js:10`](../ui/shared.js#L10)), never `innerHTML`; see [Security](security.md).

---

## Stage 5: the first question

**The developer** opens **Discussion**, types a question and sends it.

| Read | What happens |
|---|---|
| [`ui/panel.js:21`](../ui/panel.js#L21) | `createPanel`: the same panel on every page. It builds its own markup (`mount`, L57) |
| [`ui/panel.js:172`](../ui/panel.js#L172), [`:186`](../ui/panel.js#L186) | `togglePicker` → `addToMessage`: the button next to **Send** points at the page; the line lands at the cursor |
| [`ui/picker.js:21`](../ui/picker.js#L21) | `startPicking`: the inspector's element picker. Capture-phase listeners keep clicks from the page; the keys walk the tree (`onKey`, L89); the four highlight boxes (`boxes`, L212) |
| [`ui/picker.js:271`](../ui/picker.js#L271), [`:329`](../ui/picker.js#L329) | `describe` → `context`: where it is in the page's own words (section, block, tab, row and column, node), then its text |
| [`ui/panel.js:409`](../ui/panel.js#L409) | `sendMessage`: `POST /messages` with `{ text, topic? }` or `{ threadId, text }` |
| [`src/http.ts:202`](../src/http.ts#L202) | `handleAction`: Origin check (L203), JSON only, size limit, then the action. `messages` is at L235 |
| [`src/store.ts:179`](../src/store.ts#L179) | `addDeveloperMessage`: limits (12 questions, 8 topics), a new thread `t1` with an auto-named topic (`autoTopic`, L170) |
| [`src/store.ts:264`](../src/store.ts#L264) | `deliverQueued`: marks the message delivered and builds the `QuestionResult`. Since the agent is waiting, its `waiter` is called right away |
| [`src/handoff.ts:42`](../src/handoff.ts#L42) | `waitWithProgress` returns: the agent's blocked tool call **finishes** |
| [`src/index.ts:103`](../src/index.ts#L103) | `result` → `describe` (L174) → `describeQuestion` (L114): the text the agent reads. The question is wrapped in `<developer-question>` tags so it can't pose as instructions |
| [`src/index.ts:109`](../src/index.ts#L109) | `POINTED`: a question holding a line from the context picker gets one sentence saying what such a line is (L136) |

**On the page:** the thread shows *Agent is looking into it…*. The state comes from `threadState`
([`src/store.ts:163`](../src/store.ts#L163)): `queued` → `answering` → `answered`.

**Check:** in `npm run preview`, ask a question and watch the terminal print it, then the simulated answer
arrive about 2.5 s later.

---

## Stage 6: the agent answers (and maybe revises)

| Read | What happens |
|---|---|
| [`src/index.ts:92`](../src/index.ts#L92) | The `continue_decision` handler |
| [`src/schema.ts:199`](../src/schema.ts#L199) | `ContinueDecision`: `answers`, `revise` (patches, new options, recommendation, overview), `deepDives` |
| [`src/handoff.ts:74`](../src/handoff.ts#L74) | `continueDecision`: apply, then either remind (something still open) or wait again |
| [`src/store.ts:332`](../src/store.ts#L332) | `applyAgentReply`: **all or nothing**. Answers to cancelled questions are dropped; option patches are merged and the whole request is re-validated; deep dives are validated block by block |
| [`ui/app.js:283`](../ui/app.js#L283), [`ui/panel.js:343`](../ui/panel.js#L343) | The page marks *New* / *Updated* options and shows a note in the thread |

**The loop:** in Claude Code the agent keeps going in the same turn, so it calls `continue_decision` and
blocks again until the next question, a deep-dive request or the choice. See [Discussion](discussion.md).

### Queueing and cancelling

| Read | What happens |
|---|---|
| [`src/store.ts:264`](../src/store.ts#L264) | A question sent while the agent is busy stays undelivered (*Queued*) and is returned by the next `waitForNext` |
| [`src/store.ts:282`](../src/store.ts#L282) | `unansweredQuestions`: what triggers the reminder in `continueDecision` |
| [`ui/panel.js:447`](../ui/panel.js#L447) → [`src/store.ts:211`](../src/store.ts#L211) | Cancel: not delivered yet → removed (and the text given back); delivered → marked withdrawn, the answer dropped |

---

## Stage 7: a deep dive

**The developer** clicks **Dive into** on an option. A new tab opens.

| Read | What happens |
|---|---|
| [`ui/app.js:167`](../ui/app.js#L167), [`:245`](../ui/app.js#L245) | The card's link (one named tab per option) and its status (*Preparing…*, *Ready*) |
| [`src/http.ts:140`](../src/http.ts#L140) | `/d/<id>/options/<optionId>` serves [`ui/dive.html`](../ui/dive.html) |
| [`ui/dive.js:18`](../ui/dive.js#L18), [`:39`](../ui/dive.js#L39) | `boot` → `requestDive`: `POST /dives` (idempotent) |
| [`src/http.ts:243`](../src/http.ts#L243) → [`src/store.ts:245`](../src/store.ts#L245) | `addDiveRequest`: reaches the agent like a question (`deliverQueued`) |
| [`src/index.ts:114`](../src/index.ts#L114) | `describeQuestion`: the first request of a decision carries the catalog (unless fetched recently); later ones point back to it |
| [`src/blocks.ts:280`](../src/blocks.ts#L280), [`:310`](../src/blocks.ts#L310) | `DeepDiveInput` (the page the agent built for **this** option) and `validateDive` (errors name the section, block, kind and repeat its format) |
| [`ui/dive.js:64`](../ui/dive.js#L64), [`:135`](../ui/dive.js#L135) | `apply` → `renderDive`: sections in the agent's order, the first one leading |

### The files block: real code from disk

| Read | What happens |
|---|---|
| [`ui/blocks.js:127`](../ui/blocks.js#L127) | `filesBlock`: today's tree vs the tree with this option |
| [`src/http.ts:176`](../src/http.ts#L176) → [`src/store.ts:478`](../src/store.ts#L478) | `/file`: only files a ready deep dive lists (`diveFilePaths`) |
| [`src/files.ts:158`](../src/files.ts#L158) | `readProjectFile`: inside the project root (realpath), no secrets, no binaries, size limit |
| [`ui/blocks.js:371`](../ui/blocks.js#L371) | `applyHunks`: the agent's changed line ranges spliced into today's file, so unchanged lines are real |

### Selecting from a deep dive

| Read | What happens |
|---|---|
| [`ui/dive.js:184`](../ui/dive.js#L184) | **Select this option** posts on a `BroadcastChannel` |
| [`ui/app.js:596`](../ui/app.js#L596) | The decision tab receives it and selects the card. Confirming always happens on the decision page |

---

## Stage 8: one conversation on every page

| Read | What happens |
|---|---|
| [`ui/panel.js:28`](../ui/panel.js#L28)–[`:56`](../ui/panel.js#L56) | Open state, active topic, read answers and drafts, per decision in `localStorage` |
| [`ui/panel.js:57`](../ui/panel.js#L57) (`mount`) | The `storage` event keeps tabs in step; `BroadcastChannel` makes them refresh when a message is sent |
| [`ui/app.js:709`](../ui/app.js#L709), [`ui/dive.js:172`](../ui/dive.js#L172) | Each page's example questions |

---

## Stage 9: the decision

**The developer** selects a card, optionally writes why, and clicks **Confirm decision**.

| Read | What happens |
|---|---|
| [`ui/app.js:255`](../ui/app.js#L255), [`:265`](../ui/app.js#L265) | `select` and `applySelection`: card, matrix column, diagram and overview tabs follow |
| [`ui/app.js:610`](../ui/app.js#L610), [`:618`](../ui/app.js#L618) | `wireBar` → `send('submit')` |
| [`src/http.ts:260`](../src/http.ts#L260) | Validates the option id, then settles |
| [`src/store.ts:144`](../src/store.ts#L144) | `settle`: **the first outcome wins**; calls the agent's `waiter` |
| [`src/index.ts:174`](../src/index.ts#L174) | `describe`: *The developer chose …, their rationale …*. Other outcomes tell the agent to ask in chat (cancelled) or to stop (stopped) |

**Other endings**

| Ending | Read |
|---|---|
| **Not now** | [`ui/app.js:618`](../ui/app.js#L618) `send('cancel')` → [`src/http.ts:229`](../src/http.ts#L229) |
| **Stop task** (two clicks) | [`ui/app.js:720`](../ui/app.js#L720) → [`src/http.ts:229`](../src/http.ts#L229) |
| Esc in the agent | the abort signal in [`src/store.ts:302`](../src/store.ts#L302) → `aborted` |
| `ARQUI_TIMEOUT_MS` | the optional timer in `waitForNext` → `timeout` |

---

## Stage 10: clean-up

| Read | What happens |
|---|---|
| [`ui/app.js:761`](../ui/app.js#L761), [`:792`](../ui/app.js#L792) | The page closes: bar hidden, discussion read-only, a banner says what happened |
| [`src/store.ts:13`](../src/store.ts#L13) | A settled decision stays 10 minutes so open tabs can show the end state; an untouched open one is dropped after 2 hours |
| [`src/store.ts:499`](../src/store.ts#L499) | `sweep`: expiry checked lazily on access, no timers keeping the process alive |
| [`src/http.ts:38`](../src/http.ts#L38) | `maybeIdleShutdown`: the HTTP server stops 30 s after the last open decision settles |

---

## Cross-cutting topics

| Topic | Where |
|---|---|
| Security model | [Security](security.md); [`src/http.ts:21`](../src/http.ts#L21) (the summary comment), the token check in [`src/store.ts:115`](../src/store.ts#L115), text-only rendering in every `ui/` file |
| Token budget | [MCP tools: Token budget](tools.md#token-budget); short schema descriptions, guidance in results |
| Block catalog | [`src/blocks.ts`](../src/blocks.ts) (formats) and [`ui/blocks.js`](../ui/blocks.js) (drawing): adding a kind means a schema + spec there and a renderer here |

## Learning by running

| Command | Use it to |
|---|---|
| `npm test` | Read the tests as executable documentation: [`smoke-http`](../scripts/smoke-http.mjs) (security and serving), [`smoke-handoff`](../scripts/smoke-handoff.mjs) (stage 3 and 9), [`smoke-threads`](../scripts/smoke-threads.mjs) (stages 5–8) |
| `npm run preview` | Walk the whole journey without an agent; `ui/` changes show on reload |
| `node scripts/call.mjs <payload.json> [tool]` | Call one tool over real MCP, like an agent would |

## Suggested reading order

- [ ] Stage 1: `package.json`, `src/index.ts` (top to `createServer`)
- [ ] Stage 2: `src/blocks.ts` (`BLOCKS`, `fullCatalogText`)
- [ ] Stage 3: `src/schema.ts`, `src/handoff.ts`, `src/store.ts` (`createPending`, `waitForNext`), `src/http.ts` (`start`)
- [ ] Stage 4: `src/http.ts` (`handle`), `ui/app.js` (`boot` to `renderDecision`), `ui/shared.js` (`h`, `api`, `diagram`)
- [ ] Stages 5–6: `ui/panel.js`, `src/store.ts` (`addDeveloperMessage`, `deliverQueued`, `applyAgentReply`), `src/index.ts` (`describeQuestion`)
- [ ] Stage 7: `ui/dive.js`, `ui/blocks.js`, `src/files.ts`
- [ ] Stages 8–10: `ui/panel.js` (local state), `src/store.ts` (`settle`, `sweep`), `src/http.ts` (`maybeIdleShutdown`)
- [ ] Then read `scripts/smoke-threads.mjs` top to bottom: it replays the whole journey
