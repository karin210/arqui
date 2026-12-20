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
                                                               ui/decision-bar.js (choose and confirm, every page)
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
| [`src/index.ts:338`](../src/index.ts#L338) | `serveStdio(createServer)`: the agent starts arqui as a child process and talks JSON-RPC over stdin/stdout |
| [`src/index.ts:12`](../src/index.ts#L12) | Why there's never a `console.log`: stdout **is** the protocol. Logs go to stderr |
| [`src/index.ts:46`](../src/index.ts#L46) | `INSTRUCTIONS`: when the agent opens a view by itself, sent as the MCP server instructions; the start of `request_decision`'s description repeats it for clients that only show tools |
| [`src/index.ts:59`](../src/index.ts#L59) | `createServer()` registers the five tools: `get_block_catalog` (L62), `request_decision` (L76), `continue_decision` (L117), `wait_decision` (L133), `close_decision` (L149) |
| [`src/schema.ts:119`](../src/schema.ts#L119), [`src/schema.ts:225`](../src/schema.ts#L225) | The zod schemas passed as `inputSchema`. The SDK turns them into the JSON Schema the agent sees in `tools/list`, so their `.describe()` texts are instructions the agent reads on every turn |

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
| [`src/index.ts:76`](../src/index.ts#L76) | The `request_decision` description: when to use it, research narrowly, diagrams as changes, no time estimates |
| [`src/index.ts:62`](../src/index.ts#L62) | `get_block_catalog`: the agent calls it first when it wants to compose the page. It records the time (`catalogFetchedAt`, L38) |
| [`src/blocks.ts:448`](../src/blocks.ts#L448) | `fullCatalogText()`: what the catalog returns, the overview rules, the deep-dive format, hints and every block format |
| [`src/blocks.ts:86`](../src/blocks.ts#L86) | `BLOCKS`: the 16 block kinds. Each has a zod `schema` (to validate) and a `spec` (what the agent is told) |
| [`src/blocks.ts:425`](../src/blocks.ts#L425) | `ARCHETYPES`: which blocks suit which kind of decision |
| [`src/blocks.ts:276`](../src/blocks.ts#L276) | `NO_TIME_ESTIMATES`: the rule repeated wherever the agent writes content |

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
| [`src/blocks.ts:378`](../src/blocks.ts#L378) | `checkOverview`: overview blocks, per-option keys, the built-ins, and each block's data against its kind (errors carry the expected format) |
| [`src/common.ts`](../src/common.ts) | Shared pieces: `Id`, `Change`, `checkGraph`, `RelPath`, `formatIssues` |

If anything is wrong the SDK returns the zod issues to the agent and **nothing opens**.

### 3b. Registering the decision and opening the browser

| Read | What happens |
|---|---|
| [`src/index.ts:99`](../src/index.ts#L99) | The handler. Marks the catalog as already sent if it was fetched in the last 30 minutes (`onReady`) |
| [`src/index.ts:23`](../src/index.ts#L23) | `waitOptions`: the abort signal (Esc in the agent) and MCP progress notifications |
| [`src/handoff.ts:83`](../src/handoff.ts#L83) | `runDecision`: create the decision, build the URL, open the browser, report the URL, wait |
| [`src/store.ts:133`](../src/store.ts#L133) | `createPending`: a random 16-hex id (the URL) and a 192-bit token (the secret). Kept in memory only (`pending`, L131) |
| [`src/http.ts:51`](../src/http.ts#L51), [`:33`](../src/http.ts#L33), [`:65`](../src/http.ts#L65) | `getOrigin` → `ensureServer` → `start`: the HTTP server starts lazily on `127.0.0.1`, port 0 (the OS picks one), `unref()` so it never keeps the process alive |
| [`src/open.ts:6`](../src/open.ts#L6) | `tryOpenBrowser`: no shell, best effort. That's why the URL is also sent as a progress message |

### 3c. The agent waits

| Read | What happens |
|---|---|
| [`src/handoff.ts:60`](../src/handoff.ts#L60) | `waitWithProgress`: a heartbeat every 15 s, then wait. The slice and grace periods are at the top of the file (`WAIT_SLICE_MS`, L24) |
| [`src/store.ts:425`](../src/store.ts#L425) | `waitForNext`: returns queued questions right away, otherwise stores a `waiter` callback and returns a Promise. **The agent's tool call is that Promise.** A check every 250 ms ends it with `waiting` after the slice, or `away` if the view never got the developer's focus (or they left it, with `ARQUI_AWAY_GRACE_MS` set; off by default). Abort (Esc) → `away`, the decision stays open |
| [`src/store.ts:195`](../src/store.ts#L195), [`:205`](../src/store.ts#L205) | `reportPresence` and `isPresent`: each page reports whether it has the focus; the developer is in the view while one focused page keeps reporting |
| [`src/store.ts:27`](../src/store.ts#L27), [`:35`](../src/store.ts#L35), [`:57`](../src/store.ts#L57) | What can end the wait: an `Outcome` (decided, cancelled, stopped, timeout), a `QuestionResult`, or `waiting` / `away` (with why: left, not-opened, detached) |
| [`src/index.ts:283`](../src/index.ts#L283) | `inChat`: what the agent is told after `away`, ending its turn and asking before `close_decision` |

**Check:** `npm run preview` does this without an agent ([`scripts/preview.mjs`](../scripts/preview.mjs)):
same `runDecision`, then a simulated agent.

---

## Stage 4: the developer reads the decision page

| Read | What happens |
|---|---|
| [`src/http.ts:118`](../src/http.ts#L118) | `handle`: the Host check (anti DNS-rebinding, L120), then routing |
| [`src/http.ts:135`](../src/http.ts#L135) | `/d/<id>?t=<token>`: the page, only with the right token, with a strict CSP (L114) |
| [`src/http.ts:97`](../src/http.ts#L97) | UI files are read **once** at startup (so the page always matches the server's code), and only by exact name (`ASSET_ROUTE`, L113) |
| [`ui/index.html`](../ui/index.html) | The page skeleton: intro with the recommendation beside it, `#preface` (overview sections with placement "before"), the options, `#overview` (with the matrix and the diagram). The decision bar is added by `ui/decision-bar.js` |
| [`ui/shared.js:33`](../ui/shared.js#L33) | `api()`: every request carries the token in the `x-arqui-token` header |
| [`ui/app.js:47`](../ui/app.js#L47) | `boot`: fetch the snapshot, mount the panel, render, start polling |
| [`src/http.ts:160`](../src/http.ts#L160) → [`src/store.ts:629`](../src/store.ts#L629) | `GET /api/decisions/<id>` returns `snapshot()`. `?v=` returns `{ unchanged: true }` when nothing changed |
| [`src/store.ts:661`](../src/store.ts#L661) → [`src/schema.ts:303`](../src/schema.ts#L303) | `pageRequest` expands each option's diagram changes into a full graph (`expandTopology`) and applies block defaults |
| [`ui/app.js:91`](../ui/app.js#L91) | `applySnapshot`: re-renders only what changed |
| [`ui/app.js:131`](../ui/app.js#L131) | `renderDecision`: recommendation (L160), cards (L181), overview (L376), matrix (L320), diagram tabs (L472) |
| [`ui/app.js:376`](../ui/app.js#L376), [`:436`](../ui/app.js#L436) | The composed overview: the agent's sections, per-option tabs, and the matrix and diagram moved into place |
| [`ui/blocks.js:9`](../ui/blocks.js#L9), [`:30`](../ui/blocks.js#L30) | `RENDER` and `renderBlock`: one renderer per block kind, shared with the deep dives |
| [`ui/shared.js:179`](../ui/shared.js#L179), [`:311`](../ui/shared.js#L311) | `diagram` and `layout`: the in-house layered graph layout and the edge diff against today |
| [`ui/app.js:515`](../ui/app.js#L515) | Diagram zoom: buttons, Ctrl+wheel, drag to pan |
| [`ui/export.js:14`](../ui/export.js#L14) | `enableExport`: Copy as image / Download PNG on every section; `layout` (L125) measures a clone off screen, `render` (L97) draws it from an SVG `<foreignObject>` onto a canvas |
| [`ui/app.js:688`](../ui/app.js#L688) | `startPolling`: every 2 s. Three failures in a row = the server is gone ("arqui has stopped") |

### Links that open the developer's editor

| Read | What happens |
|---|---|
| [`ui/shared.js:575`](../ui/shared.js#L575) | `enhanceRefs`: turns real file paths and defined symbols into editor links. Only **real** ones: checked against the file list |
| [`src/http.ts:175`](../src/http.ts#L175) → [`src/files.ts:63`](../src/files.ts#L63) | `/tree`: the project's file names (skips `node_modules`, `.git`…) |
| [`src/http.ts:229`](../src/http.ts#L229) → [`src/files.ts:156`](../src/files.ts#L156) | `/resolve`: where a symbol is **defined**, across languages |
| [`src/editor.ts:19`](../src/editor.ts#L19) | Which editor: the picker, then `ARQUI_EDITOR`, then detection (L27), then VS Code |
| [`ui/shared.js:635`](../ui/shared.js#L635) | The "Open in" picker, shown only while the page has a link to open |

**Things to notice**
- Every string on the page was written by an LLM that read arbitrary code. Rendering uses text nodes only
  (`h()` in [`ui/shared.js:10`](../ui/shared.js#L10)), never `innerHTML`; see [Security](security.md).

---

## Stage 5: the first question

**The developer** opens **Discussion**, types a question and sends it.

| Read | What happens |
|---|---|
| [`ui/panel.js:21`](../ui/panel.js#L21) | `createPanel`: the same panel on every page. It builds its own markup (`mount`, L94) |
| [`ui/panel.js:213`](../ui/panel.js#L213), [`:231`](../ui/panel.js#L231) | `togglePicker` → `addReference` (L285) and `askForSuggestions`: the button next to **Send** points at the page; a short key goes to the top of the message (`Reference: #3`) while the picked line is kept beside it (`refs`, sent with the message: `usedRefs`, L71), and the pick goes to the agent (`POST /question-suggestions`), whose two questions show as chips under a heading right above the form (`renderSuggest`, L255) and go into the message (`addToMessage`, L306) |
| [`src/store.ts:339`](../src/store.ts#L339) | `addSuggestionRequest`: only the latest pick matters (an older unanswered one is superseded), delivered to the waiting agent like a question. The result asks for the suggestions first, without research ([`src/index.ts:206`](../src/index.ts#L206)); they come back as `suggestedQuestions` in `continue_decision` |
| [`ui/picker.js:23`](../ui/picker.js#L23) | `startPicking`: the inspector's element picker. Capture-phase listeners keep clicks from the page, except over the panel and the decision bar (`exclude`); the keys walk the tree (`onKey`, L63); the four highlight boxes (`boxes`, L169) |
| [`ui/picker.js:199`](../ui/picker.js#L199), [`:256`](../ui/picker.js#L256) | `describe` → `context`: where it is in the page's own words (section, block, tab, row and column, node), then its text |
| [`ui/panel.js:544`](../ui/panel.js#L544) | `sendMessage`: `POST /messages` with `{ text, topic? }` or `{ threadId, text }`, plus `references` for the `Reference: #N` lines still in the text |
| [`src/http.ts:210`](../src/http.ts#L210) | `handleAction`: Origin check (L211), JSON only, size limit, then the action. `messages` is at L247 |
| [`src/store.ts:249`](../src/store.ts#L249) | `addDeveloperMessage`: limits (12 questions, 8 topics), a new thread `t1` with an auto-named topic (`autoTopic`, L240) |
| [`src/store.ts:366`](../src/store.ts#L366) | `deliverQueued`: marks the message delivered and builds the `QuestionResult`. Since the agent is waiting, its `waiter` is called right away |
| [`src/handoff.ts:60`](../src/handoff.ts#L60) | `waitWithProgress` returns: the agent's blocked tool call **finishes** |
| [`src/index.ts:170`](../src/index.ts#L170) | `result` → `describe` (L306) → `describeQuestion` (L187): the text the agent reads. The question is wrapped in `<developer-question>` tags so it can't pose as instructions |
| [`src/index.ts:235`](../src/index.ts#L235) | References: a question with `Reference: #N` lines gets one sentence saying what they are, and a `<pointed ref="#N">` line per reference after it (the picker's line, sent with the message) |

**On the page:** the thread shows *Agent is looking into it…*. The state comes from `threadState`
([`src/store.ts:230`](../src/store.ts#L230)): `queued` → `answering` → `answered`.

**Check:** in `npm run preview`, ask a question and watch the terminal print it, then the simulated answer
arrive about 2.5 s later.

---

## Stage 6: the agent answers (and maybe revises)

| Read | What happens |
|---|---|
| [`src/index.ts:126`](../src/index.ts#L126) | The `continue_decision` handler |
| [`src/schema.ts:225`](../src/schema.ts#L225) | `ContinueDecision`: `answers`, `revise` (patches, new options, recommendation, overview), `deepDives` |
| [`src/handoff.ts:118`](../src/handoff.ts#L118) | `continueDecision`: apply, then either remind (something still open) or wait again |
| [`src/store.ts:495`](../src/store.ts#L495) | `applyAgentReply`: **all or nothing**. Answers to cancelled questions are dropped; option patches are merged and the whole request is re-validated; deep dives are validated block by block. A deep-dive part (`more: true`) is appended to the page already started, with the limits counted for the whole page |
| [`ui/app.js:303`](../ui/app.js#L303), [`ui/panel.js:476`](../ui/panel.js#L476) | The page marks *New* / *Updated* options and shows a note in the thread |

**The loop:** the agent keeps going in the same turn, so it calls `continue_decision` and waits again
until the next question, a deep-dive request or the choice, calling `wait_decision` after each "still
waiting". See [Discussion](discussion.md).

### Queueing and cancelling

| Read | What happens |
|---|---|
| [`src/store.ts:366`](../src/store.ts#L366) | A question sent while the agent is busy stays undelivered (*Queued*) and is returned by the next `waitForNext` |
| [`src/store.ts:394`](../src/store.ts#L394) | `unansweredQuestions`: what triggers the reminder in `continueDecision` |
| [`ui/panel.js:588`](../ui/panel.js#L588) → [`src/store.ts:287`](../src/store.ts#L287) | Cancel: not delivered yet → removed (and the text given back); delivered → marked withdrawn, the answer dropped |

---

## Stage 7: a deep dive

**The developer** clicks **Dive into** on an option. A new tab opens.

| Read | What happens |
|---|---|
| [`ui/app.js:181`](../ui/app.js#L181), [`:259`](../ui/app.js#L259) | The card's link (one named tab per option) and its status (*Preparing…*, *Ready*) |
| [`src/http.ts:144`](../src/http.ts#L144) | `/d/<id>/options/<optionId>` serves [`ui/dive.html`](../ui/dive.html) |
| [`ui/dive.js:23`](../ui/dive.js#L23), [`:49`](../ui/dive.js#L49) | `boot` → `requestDive`: `POST /dives` (idempotent) |
| [`src/http.ts:255`](../src/http.ts#L255) → [`src/store.ts:322`](../src/store.ts#L322) | `addDiveRequest`: reaches the agent like a question (`deliverQueued`) |
| [`src/index.ts:187`](../src/index.ts#L187) | `describeQuestion`: the first request of a decision carries the catalog (unless fetched recently); later ones point back to it |
| [`src/index.ts:180`](../src/index.ts#L180), [`:228`](../src/index.ts#L228) | UI on demand: each question says the page it was asked on (`askedOn`, from the message's `page`, which the panel sends: [`ui/panel.js:31`](../ui/panel.js#L31)), and WHERE NEW UI GOES tells the agent: a block asked for on a deep dive is added there (`deepDives[].add`), on the decision page to the overview (`revise.addOverview`), and a new option always on the decision page. What's added is tagged New ([`ui/app.js:405`](../ui/app.js#L405), and in `renderDive`) |
| [`src/blocks.ts:290`](../src/blocks.ts#L290), [`:324`](../src/blocks.ts#L324) | `DeepDiveInput` (the page the agent built for **this** option) and `validateDive` (errors name the section, block, kind and repeat its format) |
| [`ui/dive.js:74`](../ui/dive.js#L74), [`:158`](../ui/dive.js#L158) | `apply` → `renderDive`: sections in the agent's order, the first one leading. A deep dive comes in parts: a later part only adds the sections after those shown, and what's new fades in (`appear`, L201) |

### The files block: real code from disk

| Read | What happens |
|---|---|
| [`ui/blocks.js:127`](../ui/blocks.js#L127) | `filesBlock`: today's tree vs the tree with this option |
| [`src/http.ts:184`](../src/http.ts#L184) → [`src/store.ts:688`](../src/store.ts#L688) | `/file`: only files a ready deep dive lists (`diveFilePaths`) |
| [`src/files.ts:23`](../src/files.ts#L23) | `resolveProjectRoot`: each decision's project, the folder the agent researched (`projectRoot`, required); an absolute, existing folder, never a drive root or the home folder. A deep dive that changes files the folder lacks gets a warning back (`missingFromProject`, [`src/handoff.ts:103`](../src/handoff.ts#L103)) |
| [`src/files.ts:182`](../src/files.ts#L182) | `readProjectFile`: inside the decision's project root (realpath), no secrets, no binaries, size limit |
| [`ui/blocks.js:371`](../ui/blocks.js#L371) | `applyHunks`: the agent's changed line ranges spliced into today's file, so unchanged lines are real |

### Selecting from a deep dive

| Read | What happens |
|---|---|
| [`ui/dive.js:235`](../ui/dive.js#L235) | **Choose this option** picks the deep dive's option in the decision bar |
| [`ui/decision-bar.js:61`](../ui/decision-bar.js#L61) | The choice and the rationale live in `localStorage`, per decision: the `storage` event makes the other tabs follow (the decision page checks the card and flashes it) |

---

## Stage 8: one conversation on every page

| Read | What happens |
|---|---|
| [`ui/panel.js:38`](../ui/panel.js#L38)–[`:65`](../ui/panel.js#L65) | Open state, active topic, read answers and drafts (with their references), per decision in `localStorage` |
| [`ui/panel.js:183`](../ui/panel.js#L183) (`mount`) | The `storage` event keeps tabs in step; `BroadcastChannel` makes them refresh when a message is sent |
| [`ui/app.js:705`](../ui/app.js#L705), [`ui/dive.js:222`](../ui/dive.js#L222) | Each page's example questions |

---

## Stage 9: the decision

**The developer** selects a card (or picks from the bar's list, on any page), optionally writes why, and clicks **Confirm decision**.

| Read | What happens |
|---|---|
| [`ui/app.js:270`](../ui/app.js#L270), [`:289`](../ui/app.js#L289) | `select` and `applySelection`: card, matrix column, diagram and overview tabs follow, and so does the decision bar |
| [`ui/decision-bar.js:21`](../ui/decision-bar.js#L21) | `createDecisionBar`: the same bar on every page (choice list, rationale, **Not now**, **Confirm decision**), so the decision can be sent from a deep dive too |
| [`ui/decision-bar.js:89`](../ui/decision-bar.js#L89) | `send('submit')`; on success `finish` (L117) and `receipt` (L129) turn the bar into the answer |
| [`src/http.ts:281`](../src/http.ts#L281) | Validates the option id, then settles |
| [`src/store.ts:211`](../src/store.ts#L211) | `settle`: **the first outcome wins**; calls the agent's `waiter` |
| [`src/index.ts:306`](../src/index.ts#L306) | `describe`: *The developer chose …, their rationale …*. Other outcomes tell the agent to ask in chat (cancelled) or to stop (stopped) |

**Other endings**

| Ending | Read |
|---|---|
| **Not now** | [`ui/decision-bar.js:89`](../ui/decision-bar.js#L89) `send('cancel')` → [`src/http.ts:241`](../src/http.ts#L241) |
| **Stop task** (two clicks) | [`ui/app.js:716`](../ui/app.js#L716) → [`src/http.ts:241`](../src/http.ts#L241) |
| The developer leaves the view | [`ui/shared.js:47`](../ui/shared.js#L47) `watchPresence` → [`src/http.ts:165`](../src/http.ts#L165) → `waitForNext` → `away`; the agent ends its turn |
| An answer in the chat | [`src/handoff.ts:190`](../src/handoff.ts#L190) `closeDecision` → [`src/store.ts:473`](../src/store.ts#L473) `closeFromChat` → `decided`/`cancelled` with `via: 'chat'` |
| Esc in the agent | the abort signal in [`src/store.ts:425`](../src/store.ts#L425) → `away`; the decision stays open for the next `wait_decision` ([`src/handoff.ts:173`](../src/handoff.ts#L173)) |
| `ARQUI_TIMEOUT_MS` | `d.deadline`, checked in `waitForNext` → `timeout` |

---

## Stage 10: clean-up

| Read | What happens |
|---|---|
| [`ui/app.js:761`](../ui/app.js#L761), [`:780`](../ui/app.js#L780) | The page closes: discussion read-only. After the developer's own click, the bar shows the answer (`receipt` in [`ui/decision-bar.js:129`](../ui/decision-bar.js#L129)); other endings show a banner (`showClosed`), including "Decided" when another page of the decision sent it, and "arqui has stopped" |
| [`src/store.ts:19`](../src/store.ts#L19) | A settled decision stays 10 minutes so open tabs can show the end state; an untouched open one is dropped after 2 hours |
| [`src/store.ts:702`](../src/store.ts#L702) | `sweep`: expiry checked lazily on access, no timers keeping the process alive |
| [`src/http.ts:40`](../src/http.ts#L40) | `maybeIdleShutdown`: the HTTP server stops 30 s after the last open decision settles |

---

## Cross-cutting topics

| Topic | Where |
|---|---|
| Security model | [Security](security.md); [`src/http.ts:23`](../src/http.ts#L23) (the summary comment), the token check in [`src/store.ts:161`](../src/store.ts#L161), text-only rendering in every `ui/` file |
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
