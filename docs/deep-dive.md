# Deep dive

Every option card has a **Dive into →** link. It opens that option in its own browser tab at
`/d/<decisionId>/options/<optionId>`, where the agent breaks down what going with that option would mean for
*this* project, mostly as charts and diagrams.

## How it works

1. **Dive into** opens (or brings back) the option's tab. Each option has one named tab, so clicking again
   doesn't open a duplicate.
2. The page asks the agent for the deep dive. The request reaches the agent like a question in the
   discussion: immediately if it's waiting, or queued if it's busy.
3. While the agent reads the code, the page shows "The agent is preparing this deep dive". The card on the
   decision page shows *Preparing deep dive…*, then *Deep dive ready*.
4. The agent sends a structured `deepDives` entry through `continue_decision`, and the page draws it.

Deep dives are generated **on demand**: the agent only does the work for options you open. Expect a minute
or two per option.

## What the page shows

Sections appear only when the agent provided them, and a sticky index at the top links to each.

| Section | Shown as |
|---|---|
| **Header** | The option, the decision, effort/risk/reversibility, weighted fit, whether the **UI** changes, and **main benefits** as chips |
| **Impact** | Diverging bars from −2 (much worse) to +2 (much better) per dimension: scalability, security, performance, maintainability, debugging, UX/UI, plus criteria that matter for the project, with one line each |
| **How the app would look** | **Only when the option changes what users see or do.** 1–3 **example** screens as low-fidelity wireframes, *Today* → *With this option*, with added, modified and removed blocks marked. These are examples, not a forecast of every change |
| **How the code would look** | The project tree **today** and **with this option**, side by side, with up to **4** of the main touched files colour-coded: moved, moved and edited, new, edited, removed, with counts. Click a highlighted file to see it next to today's code (read from disk, so it's real). **Main changes** (the default) shows each change with 3 lines of context, its label, its real line numbers, and the skipped lines in between. **Whole file** shows the complete file, rebuilt by applying the agent's changes to today's file. New files show their main part. Changed lines get a light tint that you can turn off. Projects over 300 files show only the files that change |
| **Data flow** | A graph of how data moves, with new and removed nodes and connections highlighted |
| **Mental model** | A graph of the concepts a developer has to keep in mind with this option |
| **Customer journeys** | One chip per affected feature (*Login flow*, *Cart flow*…). The chosen chip shows the journey as numbered steps: user steps solid, system steps dashed, changes marked |
| **Roadmap** | Implementation phases on one timeline, each sized by its effort |
| **Risks** | A likelihood × impact matrix with numbered risks, and the list with mitigations |
| **Code impact** | Which parts of the codebase change, as small/medium/large bars with file counts |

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

## Selecting from a deep dive

Decisions are confirmed in one place, the decision page. **Select this option** on a deep dive selects it
there: the card is checked and briefly highlighted. Switch back to that tab to confirm. Browsers usually
don't allow a page to switch tabs for you, so the page tells you to.

## Lifecycle

- A deep dive stays readable after the decision closes. A banner says what happened and **Select this
  option** is disabled.
- If the agent updates the option during the discussion after the deep dive was prepared, the page warns
  that some details may be out of date.
- If the agent session ends, the page notices within a few seconds.

## For the agent

The request arrives in a `question` result, under "DEEP DIVES requested for…". The agent must deliver every
requested deep dive before it can wait again, the same rule as for questions. The full field list is in
[MCP tools](tools.md#deep-dives).
