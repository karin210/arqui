# Code tour: reasonBoard, following the developer's journey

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
                                                               ui/zoom.js   (diagram size and zoom)
                                                               ui/picker.js (point at the page, quote it)
                                                               ui/decision-bar.js (choose and confirm, every page)
   command line: src/setup.ts, src/allow.ts (register reasonBoard in the coding agents)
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

**The developer** runs `npx reasonboard setup` (or, from source, `npm install && npm run build`, then `node dist/index.js setup`) and starts a session in their agent.

| Read | What happens |
|---|---|
| [`package.json`](../package.json) | Three dependencies only: the MCP server SDK, zod, and `jsonc-parser` (edits settings files without losing their comments). `build` runs `tsc`; `bin` points at `dist/index.js` |
| [`tsconfig.json`](../tsconfig.json) | Compiles `src/` to `dist/` as ES modules |
| [`src/index.ts:381`](../src/index.ts#L381) | The same file is the command line: `setup`, `allow` and `uninstall` run and exit; with no argument, it's the server |
| [`src/setup.ts:97`](../src/setup.ts#L97) | `setupCommand`: shows the plan (`planSetup`, L36), asks to register and, separately, to allow the tools, then `setup` (L53) does what was accepted. `launchCommand` (L9) picks how agents start reasonBoard: this copy's path, or `npx` when run from it |
| [`src/allow.ts:241`](../src/allow.ts#L241) | `AGENTS`: for each of the eight agents, how to find it, register reasonBoard in it, write the rule, and take both out. `allow` (L417) applies the rule |
| [`src/uninstall.ts:81`](../src/uninstall.ts#L81) | `uninstallCommand`: the reverse of `setup`. `planUninstall` (L22) looks for what is there, installed agent or not |
| [Configuration](configuration.md) | The same by hand, e.g. `claude mcp add … npx -y reasonboard` |
| [`src/index.ts:391`](../src/index.ts#L391) | `serveStdio(createServer)`: the agent starts reasonBoard as a child process and talks JSON-RPC over stdin/stdout |
| [`src/index.ts:14`](../src/index.ts#L14) | Why there's never a `console.log`: stdout **is** the protocol. Logs go to stderr |
| [`src/index.ts:55`](../src/index.ts#L55) | `INSTRUCTIONS`: when the agent opens a view by itself, sent as the MCP server instructions; the start of `request_decision`'s description repeats it for clients that only show tools |
| [`src/index.ts:77`](../src/index.ts#L77) | `createServer()` registers the five tools: `get_block_catalog` (L81), `request_decision` (L96), `continue_decision` (L142), `wait_decision` (L159), `close_decision` (L178) |
| [`src/schema.ts:130`](../src/schema.ts#L130), [`src/schema.ts:240`](../src/schema.ts#L240) | The zod schemas passed as `inputSchema`. The SDK turns them into the JSON Schema the agent sees in `tools/list`, so their `.describe()` texts are instructions the agent reads on every turn |

**Things to notice**
- reasonBoard never allows itself: only `setup` and `allow`, typed by the developer, touch an agent's settings.
- Nothing listens on the network yet. The HTTP server starts only with the first decision (stage 3).
- The tool descriptions are written to be short: see [Token budget](tools.md#token-budget).

**Check:** `node scripts/call.mjs --list` starts the server, does the MCP handshake and prints the five
tools with their schemas ([`scripts/call.mjs`](../scripts/call.mjs)).

---

## Stage 2: the agent decides to ask

**The developer** asks the agent something like "should we use jotai here?". The agent researches the
code and decides to hand the decision over.

| Read | What happens |
|---|---|
| [`src/index.ts:96`](../src/index.ts#L96) | The `request_decision` description: when to use it, research narrowly, diagrams as changes, no time estimates |
| [`src/index.ts:81`](../src/index.ts#L81) | `get_block_catalog`: the agent calls it first when it wants to compose the page. It records the time (`catalogFetchedAt`, L40) |
| [`src/blocks.ts:464`](../src/blocks.ts#L464) | `fullCatalogText()`: what the catalog returns, the overview rules, the deep-dive format, hints and every block format |
| [`src/blocks.ts:86`](../src/blocks.ts#L86) | `BLOCKS`: the 16 block kinds. Each has a zod `schema` (to validate) and a `spec` (what the agent is told) |
| [`src/blocks.ts:441`](../src/blocks.ts#L441) | `ARCHETYPES`: which blocks suit which kind of decision |
| [`src/blocks.ts:284`](../src/blocks.ts#L284) | `NO_TIME_ESTIMATES`: the rule repeated wherever the agent writes content |

**Check:** `echo {} > empty.json && node scripts/call.mjs empty.json get_block_catalog` prints the catalog.

---

## Stage 3: `request_decision` arrives and the page opens

**The agent** sends options, pros/cons, scores, a diagram and maybe an overview. **The developer** sees a
browser tab open.

### 3a. Validation, before anything opens

| Read | What happens |
|---|---|
| [`src/schema.ts:58`](../src/schema.ts#L58) | `OptionFields`: an option. `topology` is a **change** to today's diagram (`TopologyChange`, L36) |
| [`src/schema.ts:130`](../src/schema.ts#L130) | `DecisionRequest` and its `superRefine`: unique ids, scores pointing at real criteria, the recommendation pointing at a real option |
| [`src/schema.ts:86`](../src/schema.ts#L86) | `checkTopologies`: every option's changes must make sense against `currentTopology` |
| [`src/blocks.ts:387`](../src/blocks.ts#L387) | `checkOverview`: overview blocks, per-option keys, the built-ins, and each block's data against its kind (errors carry the expected format) |
| [`src/common.ts`](../src/common.ts) | Shared pieces: `Id`, `Change`, `checkGraph`, `RelPath`, `formatIssues` |

If anything is wrong the SDK returns the zod issues to the agent and **nothing opens**.

### 3b. Registering the decision and opening the browser

| Read | What happens |
|---|---|
| [`src/index.ts:122`](../src/index.ts#L122) | The handler. Marks the catalog as already sent if it was fetched in the last 30 minutes (`onReady`) |
| [`src/index.ts:25`](../src/index.ts#L25) | `waitOptions`: the abort signal (Esc in the agent) and MCP progress notifications |
| [`src/handoff.ts:84`](../src/handoff.ts#L84) | `runDecision`: create the decision, build the URL, open the browser, report the URL, wait. From the tool it doesn't wait (`sliceMs: 0`): it returns the link for the agent to write in its chat (`linkGiven`), and `wait_decision` does the waiting |
| [`src/store.ts:139`](../src/store.ts#L139) | `createPending`: a random 16-hex id (the URL) and a 192-bit token (the secret). Kept in memory only (`pending`, L134) |
| [`src/http.ts:51`](../src/http.ts#L51), [`:33`](../src/http.ts#L33), [`:65`](../src/http.ts#L65) | `getOrigin` → `ensureServer` → `start`: the HTTP server starts lazily on `127.0.0.1`, port 0 (the OS picks one), `unref()` so it never keeps the process alive |
| [`src/open.ts:24`](../src/open.ts#L24) | `tryOpenBrowser`: no shell, best effort. That's why the URL is also sent as a progress message. `openCommands` (L11) picks the command for each OS, and `sessionEnv` (L73) finds the display on Linux when the client left it out |

### 3c. The agent waits

| Read | What happens |
|---|---|
| [`src/handoff.ts:61`](../src/handoff.ts#L61) | `waitWithProgress`: a heartbeat every 15 s, then wait. The slice and grace periods are at the top of the file (`WAIT_SLICE_MS`, L27) |
| [`src/store.ts:466`](../src/store.ts#L466) | `waitForNext`: returns queued questions right away, otherwise stores a `waiter` callback and returns a Promise. **The agent's tool call is that Promise.** A check every 250 ms ends it with `waiting` after the slice, or `away` if the view never got the developer's focus (or they left it, with `REASONBOARD_AWAY_GRACE_MS` set; off by default). Abort (Esc) → `away`, the decision stays open |
| [`src/store.ts:437`](../src/store.ts#L437), [`:453`](../src/store.ts#L453) | `expectCall` and `agentCalled`: if the agent's next call is late, its client may be asking for permission, so the page says to check the terminal |
| [`src/store.ts:202`](../src/store.ts#L202), [`:212`](../src/store.ts#L212) | `reportPresence` and `isPresent`: each page reports whether it has the focus; the developer is in the view while one focused page keeps reporting |
| [`src/store.ts:27`](../src/store.ts#L27), [`:35`](../src/store.ts#L35), [`:57`](../src/store.ts#L57) | What can end the wait: an `Outcome` (decided, cancelled, stopped, timeout), a `QuestionResult`, or `waiting` / `away` (with why: left, not-opened, detached) |
| [`src/index.ts:312`](../src/index.ts#L312) | `inChat`: what the agent is told after `away`, ending its turn and asking before `close_decision` |

**Check:** `npm run preview` does this without an agent ([`scripts/preview.mjs`](../scripts/preview.mjs)):
same `runDecision`, then a simulated agent.

---

## Stage 4: the developer reads the decision page

| Read | What happens |
|---|---|
| [`src/http.ts:135`](../src/http.ts#L135) | `handle`: the Host check (anti DNS-rebinding, L134), then routing |
| [`src/http.ts:152`](../src/http.ts#L152) | `/d/<id>?t=<token>`: the page, only with the right token, with a strict CSP (L128) |
| [`src/http.ts:97`](../src/http.ts#L97) | UI files are read **once** at startup (so the page always matches the server's code), and only by exact name (`ASSETS`, L99) |
| [`src/http.ts:128`](../src/http.ts#L128) → [`ui/i18n.js`](../ui/i18n.js) | `pageHtml` writes the decision's language into `<html>`; the page loads that catalog (`ui/locales/`) before anything draws, and `tr()` gives every text |
| [`ui/index.html`](../ui/index.html) | The page skeleton: intro with the recommendation beside it, `#preface` (overview sections with placement "before"), the options, `#overview` (with the matrix and the diagram). The decision bar is added by `ui/decision-bar.js` |
| [`ui/shared.js:35`](../ui/shared.js#L35) | `api()`: every request carries the token in the `x-reasonboard-token` header |
| [`ui/app.js:50`](../ui/app.js#L50) | `boot`: fetch the snapshot, mount the panel, render, start polling |
| [`src/http.ts:176`](../src/http.ts#L176) → [`src/store.ts:676`](../src/store.ts#L676) | `GET /api/decisions/<id>` returns `snapshot()`. `?v=` returns `{ unchanged: true }` when nothing changed |
| [`src/store.ts:709`](../src/store.ts#L709) → [`src/schema.ts:318`](../src/schema.ts#L318) | `pageRequest` expands each option's diagram changes into a full graph (`expandTopology`) and applies block defaults |
| [`ui/app.js:93`](../ui/app.js#L93) | `applySnapshot`: re-renders only what changed |
| [`ui/app.js:134`](../ui/app.js#L134) | `renderDecision`: recommendation (L163), cards (L183), overview (L360), matrix (L303), diagram tabs (L459) |
| [`ui/app.js:360`](../ui/app.js#L360), [`:422`](../ui/app.js#L422) | The composed overview: the agent's sections, per-option tabs, and the matrix and diagram moved into place |
| [`ui/blocks.js:11`](../ui/blocks.js#L11), [`:32`](../ui/blocks.js#L32) | `RENDER` and `renderBlock`: one renderer per block kind, shared with the deep dives |
| [`ui/shared.js:265`](../ui/shared.js#L265), [`:395`](../ui/shared.js#L395) | `diagram` and `layout`: the in-house layered graph layout and the edge diff against today |
| [`ui/zoom.js:40`](../ui/zoom.js#L40) | `zoomable`: every diagram's minimum text size and zoom (buttons, Ctrl+wheel, drag to pan) |
| [`ui/export.js:15`](../ui/export.js#L15) | `enableExport`: Copy as image / Download PNG on every section; `layout` (L126) measures a clone off screen, `render` (L98) draws it from an SVG `<foreignObject>` onto a canvas |
| [`ui/app.js:526`](../ui/app.js#L526) | `startPolling`: every 2 s. Three failures in a row = the server is gone ("reasonBoard has stopped") |

### Links that open the developer's editor

| Read | What happens |
|---|---|
| [`ui/shared.js:660`](../ui/shared.js#L660) | `enhanceRefs`: turns real file paths and defined symbols into editor links. Only **real** ones: checked against the file list |
| [`src/http.ts:191`](../src/http.ts#L191) → [`src/files.ts:64`](../src/files.ts#L64) | `/tree`: the project's file names (skips `node_modules`, `.git`…) |
| [`src/http.ts:245`](../src/http.ts#L245) → [`src/files.ts:157`](../src/files.ts#L157) | `/resolve`: where a symbol is **defined**, across languages |
| [`src/editor.ts:21`](../src/editor.ts#L21) | Which editor: the picker, then `REASONBOARD_EDITOR`, then detection (L29), then VS Code |
| [`ui/shared.js:720`](../ui/shared.js#L720) | The "Linked editor" picker, shown only while the page has a link to open |

**Things to notice**
- Every string on the page was written by an LLM that read arbitrary code. Rendering uses text nodes only
  (`h()` in [`ui/shared.js:12`](../ui/shared.js#L12)), never `innerHTML`; see [Security](security.md).

---

## Stage 5: the first question

**The developer** opens **Discussion**, types a question and sends it.

| Read | What happens |
|---|---|
| [`ui/panel.js:23`](../ui/panel.js#L23) | `createPanel`: the same panel on every page. It builds its own markup (`mount`, L166) |
| [`ui/panel.js:370`](../ui/panel.js#L370), [`:391`](../ui/panel.js#L391) | `togglePicker` → `addReference` (L465) and `askForSuggestions`: the button next to **Send** points at the page; a short key goes to the top of the message (`Reference: #3`) while the picked line is kept beside it (`refs`, sent with the message: `usedRefs`, L74), and the pick goes to the agent (`POST /question-suggestions`), whose two questions show as chips under a heading right above the form (`renderSuggest`, L428) and go into the message (`addToMessage`, L486) |
| [`src/store.ts:346`](../src/store.ts#L346) | `addSuggestionRequest`: only the latest pick matters (an older unanswered one is superseded), delivered to the waiting agent like a question. The result asks for the suggestions first, without research ([`src/index.ts:236`](../src/index.ts#L236)); they come back as `suggestedQuestions` in `continue_decision` |
| [`ui/picker.js:24`](../ui/picker.js#L24) | `startPicking`: the inspector's element picker. Capture-phase listeners keep clicks from the page, except over the panel and the decision bar (`exclude`); the keys walk the tree (`onKey`, L64); the four highlight boxes (`boxes`, L170) |
| [`ui/picker.js:258`](../ui/picker.js#L258), [`:315`](../ui/picker.js#L315) | `describe` → `context`: where it is in the page's own words (section, block, tab, row and column, node), then its text |
| [`ui/panel.js:741`](../ui/panel.js#L741) | `sendMessage`: `POST /messages` with `{ text, topic? }` or `{ threadId, text }`, plus `references` for the `Reference: #N` lines still in the text |
| [`src/http.ts:226`](../src/http.ts#L226) | `handleAction`: Origin check (L224), JSON only, size limit, then the action. `messages` is at L260 |
| [`src/store.ts:256`](../src/store.ts#L256) | `addDeveloperMessage`: limits (12 questions, 8 topics), a new thread `t1` with an auto-named topic (`autoTopic`, L247) |
| [`src/store.ts:373`](../src/store.ts#L373) | `deliverQueued`: marks the message delivered and builds the `QuestionResult`. Since the agent is waiting, its `waiter` is called right away |
| [`src/handoff.ts:61`](../src/handoff.ts#L61) | `waitWithProgress` returns: the agent's blocked tool call **finishes** |
| [`src/index.ts:199`](../src/index.ts#L199) | `result` → `describe` (L337) → `describeQuestion` (L216): the text the agent reads. The question is wrapped in `<developer-question>` tags so it can't pose as instructions |
| [`src/index.ts:264`](../src/index.ts#L264) | References: a question with `Reference: #N` lines gets one sentence saying what they are, and a `<pointed ref="#N">` line per reference after it (the picker's line, sent with the message) |

**On the page:** the thread shows *Agent is looking into it…*. The state comes from `threadState`
([`src/store.ts:237`](../src/store.ts#L237)): `queued` → `answering` → `answered`.

**Check:** in `npm run preview`, ask a question and watch the terminal print it, then the simulated answer
arrive about 2.5 s later.

---

## Stage 6: the agent answers (and maybe revises)

| Read | What happens |
|---|---|
| [`src/index.ts:142`](../src/index.ts#L142) | The `continue_decision` handler |
| [`src/schema.ts:240`](../src/schema.ts#L240) | `ContinueDecision`: `answers`, `revise` (patches, new options, recommendation, overview), `deepDives` |
| [`src/handoff.ts:119`](../src/handoff.ts#L119) | `continueDecision`: apply, then either remind (something still open) or wait again |
| [`src/store.ts:541`](../src/store.ts#L541) | `applyAgentReply`: **all or nothing**. Answers to cancelled questions are dropped; option patches are merged and the whole request is re-validated; deep dives are validated block by block. A deep-dive part (`more: true`) is appended to the page already started, with the limits counted for the whole page |
| [`ui/app.js:286`](../ui/app.js#L286), [`ui/panel.js:672`](../ui/panel.js#L672) | The page marks *New* / *Updated* options and shows a note in the thread |

**The loop:** the agent keeps going in the same turn, so it calls `continue_decision` and waits again
until the next question, a deep-dive request or the choice, calling `wait_decision` after each "still
waiting". See [Discussion](discussion.md).

### Queueing and cancelling

| Read | What happens |
|---|---|
| [`src/store.ts:373`](../src/store.ts#L373) | A question sent while the agent is busy stays undelivered (*Queued*) and is returned by the next `waitForNext` |
| [`src/store.ts:401`](../src/store.ts#L401) | `unansweredQuestions`: what triggers the reminder in `continueDecision` |
| [`ui/panel.js:785`](../ui/panel.js#L785) → [`src/store.ts:294`](../src/store.ts#L294) | Cancel: not delivered yet → removed (and the text given back); delivered → marked withdrawn, the answer dropped |

---

## Stage 7: a deep dive

**The developer** clicks **Dive into** on an option. A new tab opens.

| Read | What happens |
|---|---|
| [`ui/app.js:183`](../ui/app.js#L183), [`:246`](../ui/app.js#L246) | The card's link (one named tab per option) and its status (*Preparing…*, *Ready*) |
| [`src/http.ts:161`](../src/http.ts#L161) | `/d/<id>/options/<optionId>` serves [`ui/dive.html`](../ui/dive.html) |
| [`ui/dive.js:24`](../ui/dive.js#L24), [`:46`](../ui/dive.js#L46) | `boot` → `requestDive`: `POST /dives` (idempotent) |
| [`src/http.ts:271`](../src/http.ts#L271) → [`src/store.ts:329`](../src/store.ts#L329) | `addDiveRequest`: reaches the agent like a question (`deliverQueued`) |
| [`src/index.ts:216`](../src/index.ts#L216) | `describeQuestion`: the first request of a decision carries the catalog (unless fetched recently); later ones point back to it |
| [`src/index.ts:209`](../src/index.ts#L209), [`:257`](../src/index.ts#L257) | UI on demand: each question says the page it was asked on (`askedOn`, from the message's `page`, which the panel sends: [`ui/panel.js:32`](../ui/panel.js#L32)), and WHERE NEW UI GOES tells the agent: a block asked for on a deep dive is added there (`deepDives[].add`), on the decision page to the overview (`revise.addOverview`), and a new option always on the decision page. What's added is tagged New ([`ui/app.js:390`](../ui/app.js#L390), and in `renderDive`) |
| [`src/blocks.ts:298`](../src/blocks.ts#L298), [`:332`](../src/blocks.ts#L332) | `DeepDiveInput` (the page the agent built for **this** option) and `validateDive` (errors name the section, block, kind and repeat its format) |
| [`ui/dive.js:71`](../ui/dive.js#L71), [`:178`](../ui/dive.js#L178) | `apply` → `renderPrior` (L119): the option's pros, cons and scores from the decision, there before the agent answers and outside its block limit (`DIVE_SHOWS` in `src/blocks.ts` tells it not to repeat them) → `renderDive`: sections in the agent's order, the first one leading. A deep dive comes in parts: a later part only adds the sections after those shown, and what's new fades in (`appear`, L226) |

### The files block: real code from disk

| Read | What happens |
|---|---|
| [`ui/blocks.js:139`](../ui/blocks.js#L139) | `filesBlock`: today's tree vs the tree with this option |
| [`src/http.ts:200`](../src/http.ts#L200) → [`src/store.ts:736`](../src/store.ts#L736) | `/file`: only files a ready deep dive lists (`diveFilePaths`) |
| [`src/files.ts:23`](../src/files.ts#L23) | `resolveProjectRoot`: each decision's project, the folder the agent researched (`projectRoot`, required); an absolute, existing folder, never a drive root or the home folder. A deep dive that changes files the folder lacks gets a warning back (`missingFromProject`, [`src/handoff.ts:104`](../src/handoff.ts#L104)) |
| [`src/files.ts:183`](../src/files.ts#L183) | `readProjectFile`: inside the decision's project root (realpath), no secrets, no binaries, size limit |
| [`ui/blocks.js:385`](../ui/blocks.js#L385) | `applyHunks`: the agent's changed line ranges spliced into today's file, so unchanged lines are real |

### Choosing from a deep dive

| Read | What happens |
|---|---|
| [`ui/decision-bar.js:86`](../ui/decision-bar.js#L86) | The choice lives in `localStorage`, per decision: the `storage` event makes the other tabs follow (the decision page marks the card and flashes it) |

---

## Stage 8: one conversation on every page

| Read | What happens |
|---|---|
| [`ui/panel.js:41`](../ui/panel.js#L41)–[`:63`](../ui/panel.js#L63) | Open state, active topic, read answers and drafts (with their references), per decision in `localStorage` |
| [`ui/panel.js:276`](../ui/panel.js#L276) (`mount`) | The `storage` event keeps tabs in step; `BroadcastChannel` makes them refresh when a message is sent |
| [`ui/app.js:543`](../ui/app.js#L543), [`ui/dive.js:242`](../ui/dive.js#L242) | Each page's example questions |

---

## Stage 9: the decision

**The developer** picks an option from the decision bar's list, on any page, optionally writes why, and clicks **Submit decision**.

| Read | What happens |
|---|---|
| [`ui/app.js:256`](../ui/app.js#L256), [`:274`](../ui/app.js#L274) | `select` and `applySelection`: card, matrix column, diagram and overview tabs follow the choice made in the decision bar |
| [`ui/decision-bar.js:27`](../ui/decision-bar.js#L27) | `createDecisionBar`: the same bar on every page (the decision record's switch, optional reason, choice list, **Stop task**, **Submit decision**), so the decision can be sent from a deep dive too |
| [`ui/decision-bar.js:115`](../ui/decision-bar.js#L115) | `send`; on success `finish` (L174) and `receipt` (L183) turn the bar into the answer |
| [`src/http.ts:297`](../src/http.ts#L297) | Validates the option id, then settles |
| [`src/store.ts:218`](../src/store.ts#L218) | `settle`: **the first outcome wins**; calls the agent's `waiter` |
| [`src/index.ts:337`](../src/index.ts#L337) | `describe`: *The developer chose …*, their reason, how to record the decision in the project, and to ask before building ([`src/record.ts`](../src/record.ts)). Other outcomes tell the agent to ask how to go on (cancelled) or to stop (stopped) |

**Other endings**

| Ending | Read |
|---|---|
| **Stop task** (two clicks) | [`ui/decision-bar.js:134`](../ui/decision-bar.js#L134) → [`src/http.ts:257`](../src/http.ts#L257) |
| The developer leaves the view | [`ui/shared.js:49`](../ui/shared.js#L49) `watchPresence` → [`src/http.ts:181`](../src/http.ts#L181) → `waitForNext` → `away`; the agent ends its turn |
| An answer in the chat | [`src/handoff.ts:193`](../src/handoff.ts#L193) `closeDecision` → [`src/store.ts:519`](../src/store.ts#L519) `closeFromChat` → `decided`/`cancelled` with `via: 'chat'` |
| Esc in the agent | the abort signal in [`src/store.ts:466`](../src/store.ts#L466) → `away`; the decision stays open for the next `wait_decision` ([`src/handoff.ts:175`](../src/handoff.ts#L175)) |
| `REASONBOARD_TIMEOUT_MS` | `d.deadline`, checked in `waitForNext` → `timeout` |

---

## Stage 10: clean-up

| Read | What happens |
|---|---|
| [`ui/app.js:554`](../ui/app.js#L554), [`:564`](../ui/app.js#L564) | The page closes: discussion read-only. After the developer's own click, the bar shows the answer (`receipt` in [`ui/decision-bar.js:183`](../ui/decision-bar.js#L183)); other endings show a banner (`showClosed`), including "Decided" when another page of the decision sent it, and "reasonBoard has stopped" |
| [`src/store.ts:19`](../src/store.ts#L19) | A settled decision stays 10 minutes so open tabs can show the end state; an untouched open one is dropped after 2 hours |
| [`src/store.ts:750`](../src/store.ts#L750) | `sweep`: expiry checked lazily on access, no timers keeping the process alive |
| [`src/http.ts:40`](../src/http.ts#L40) | `maybeIdleShutdown`: the HTTP server stops 30 s after the last open decision settles |

---

## Cross-cutting topics

| Topic | Where |
|---|---|
| Security model | [Security](security.md); [`src/http.ts:23`](../src/http.ts#L23) (the summary comment), the token check in [`src/store.ts:168`](../src/store.ts#L168), text-only rendering in every `ui/` file |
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
