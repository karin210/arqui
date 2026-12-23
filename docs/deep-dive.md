# Deep dive

Every option card has a **Dive into →** link. It opens that option in its own browser tab at
`/d/<decisionId>/options/<optionId>`, where the agent breaks down what going with that option would mean for
*this* project, mostly as charts and diagrams.

## How it works

1. **Dive into** opens (or brings back) the option's tab. Each option has one named tab, so clicking again
   doesn't open a duplicate.
2. The page asks the agent for the deep dive. The request reaches the agent like a question in the
   discussion: immediately if it's waiting, or queued if it's busy.
3. While the agent works, the page already shows [what the decision says about the option](#what-the-page-shows),
   with a note below it on what the agent is doing. The card on the decision page shows *Preparing deep dive…*, then *Deep dive ready*.
4. The agent sends a structured `deepDives` entry through `continue_decision`, **in parts**: first
   one short section from what it already knows, without new research, then the rest, after reading the code. The page draws each part as it arrives, with a note
   that the agent is writing the rest, and each new section and block fades in. Sections already shown
   stay as they are (open tabs and file views aren't reset). The card on the decision page shows *Deep
   dive: first parts ready* in between.

Deep dives are generated **on demand**: the agent only does the work for options you open. Expect a minute
or two per option.

**Which project:** the one the agent researched. It always names it (`projectRoot`, required): its own
working directory, or the folder you named ("…for the site in `C:\projects\dental-site`"). The file tree,
today's files and the editor links all come from that folder, so they match what the agent read. The top bar
shows the folder's name (hover for the full path), and each deep-dive request reminds the agent which folder
it is. If a deep dive changes files that folder doesn't have, the agent is told: it most likely researched
somewhere else.

## What the page shows

The page is **composed by the agent for this option**. It picks the blocks that explain the option best and
puts the most important first. A library adoption might lead with a dependency graph and code; a monorepo
with the repository tree and the CI pipeline; a database change with the data model. Two options of the same
decision can get different pages: staying put might be a short page about risks, the migration a long one
with files, a timeline and a runbook.

- **The header** is always the same: the option, the decision, effort/risk/reversibility, and weighted fit.
- **From previous reasoning** comes next: the option's pros and cons and its criteria scores, as on the decision
  page. The page draws it itself, so it's there at once and takes none of the agent's blocks; the agent is told
  not to repeat it.
- **Main benefits**, as chips, come with the agent's first section.
- **Sections** follow in the agent's order, with a sticky index at the top. The first section leads the page.
  Blocks that share a section are shown side by side on wide screens.
- **Any section can be saved as an image**: **Copy as image** and **Download PNG** sit next to its title, and
  next to each block of a section with several. See
  [Saving sections as images](decision-view.md#saving-sections-as-images).

| Block | Shown as |
|---|---|
| **Impact** | Diverging bars from −2 (much worse) to +2 (much better) per dimension, with one line each |
| **Metrics** | Numbers today vs with this option as paired bars, and the change in green or red |
| **Chart** | Grouped bars for up to 3 series |
| **Graph** | Boxes and arrows, with added, modified and removed nodes and connections highlighted |
| **Tree** | A hierarchy (repository, modules, resources) with changed entries marked |
| **Sequence** | Participants as columns and messages top to bottom, with changes marked |
| **Entities** | A card per entity with its fields, and the relations between them |
| **Table** | A plain table |
| **Timeline** | Implementation phases in order, with an optional note each. No durations or dates: reasonBoard never shows time estimates |
| **Risks** | A likelihood × impact matrix with numbered risks, and the list with mitigations |
| **Files** | See below |
| **Code** | An illustrative snippet, optionally *Today* and *With this option* side by side |
| **Wireframes** | **Only when the option changes what users see or do.** 1–3 **example** screens, *Today* → *With this option*, with added, modified and removed blocks marked |
| **Steps** | One tab per flow (a user journey, a runbook, a release procedure), its steps in order with changes marked |
| **Areas** | Which parts of the codebase change, as small/medium/large bars with file counts |
| **Text** | A short note, highlighted when it's a warning |

### Files

The project tree **today** and **with this option**, side by side, with up to **4** of the main touched files
colour-coded: moved, moved and edited, new, edited, removed, with counts. Click a highlighted file to see it
next to today's code (read from disk, so it's real). **Main changes** (the default) shows each change with
3 lines of context, its label, its real line numbers, and the skipped lines in between. **Whole file** shows
the complete file, rebuilt by applying the agent's changes to today's file. New files show their main part.
Changed lines get a light tint that you can turn off. Projects over 300 files show only the files that change.

### Why changes come as hunks

For edited files the agent sends only the changed line ranges, never whole files. The page puts them into
today's file read from disk. That means:

- **less for the agent to write,** so deep dives come back sooner;
- **unchanged lines are always real code,** not the agent's rewrite of them;
- **you still get the whole file** when you want it.

If the agent's line numbers don't fit the current file, the page says so and shows its changes on their own
instead of drawing them in the wrong place.

### Opening files in your editor

Hover a file in the tree for an **↗** link that opens it in your editor. On a code pane, **↗ Open** opens
today's file at the change being shown. References elsewhere on the page work as on the
[decision page](decision-view.md#project-references).

## Asking about it

The **Discussion** panel is on deep-dive pages too, with the same topics as the decision page. See
[Discussion](discussion.md#on-every-page). Its picker works here as well: point at a block, a table row or a
diagram node, and the line it adds starts with the deep dive's option, then the section and block. See
[Pointing at the page](discussion.md#pointing-at-the-page).

**Ask for more on this page.** A question sent from a deep dive says so, and the agent treats it as being
about this option unless you say otherwise. Ask for another chart, diagram or table, and the agent adds a
section to the end of this deep dive (`deepDives[].add`) without redoing the page: it gets a **New** tag and
fades in, and open tabs and file views stay as they are. Ask to assess another option, and it goes on the
decision page, since options live there. The thread's note says so, with a link back to the decision page.
See [Asking for new UI](discussion.md#asking-for-new-ui).

## Deciding from a deep dive

The decision bar at the bottom is the same as on the decision page: write why if you like, pick an option, then
**Submit decision**, without going back to the decision page. **Stop task** is there too.

The choice, the reason and the **Record decision** switch follow you between tabs: pick on a deep dive and the decision page marks that
card as *Your choice* (briefly highlighted), and the other way round. Once you confirm, the bar shows the answer where you
clicked, and the other tabs of the decision show **Decided: *option***.

## Lifecycle

- A deep dive stays readable after the decision closes. A banner, or the decision bar if you
  finished from this page, says what happened.
- If the agent updates the option during the discussion after the deep dive was prepared, the page warns
  that some details may be out of date.
- If the agent session ends, the page notices within a few seconds.

## For the agent

The request arrives in a `question` result, under "DEEP DIVES requested for…". The first one of a decision
carries the block catalog; later ones point back to it. The agent
must deliver every requested deep dive before it can wait again, the same rule as for questions. The format
is in [MCP tools](tools.md#deep-dives).
