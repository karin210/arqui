# The decision view

The page reasonBoard opens in the browser. It follows your system's light or dark theme.

**Closed the tab by accident?** The agent writes the page's link in its chat when it opens ("Decision view: http://127.0.0.1…").
Open it again: everything is still there. It works while the decision is open and the agent's session is running.

## Language

The view is in the language you write to the agent in. The page's own text (buttons, labels, messages) is available in
**English** and **Spanish**; in any other language it stays in English. See [Languages](languages.md).

## Top bar

- **Status pill**: the agent's connection to the page, with a coloured dot.
  - Green, "Agent connected · waiting for you": the agent is waiting on your decision. To talk to it in its
    chat first, press Esc there.
  - Grey (pulsing), "Agent connected · answering…" (or "working…"): the agent is busy with something from
    the page.
  - Amber, "Agent paused · not watching this page": the agent isn't waiting on the page (you pressed Esc,
    wrote to it in its chat, or the page didn't get your focus in its first 30 seconds). A strip under the top
    bar says so. A click here is still recorded, and questions asked here wait, until you say **continue** to
    it in your terminal. See [Answering in the chat](discussion.md#answering-in-the-chat).
  - Amber, "Agent not responding · check its terminal": the agent should have called again and didn't. Its
    client may be **asking for your approval** there. The strip says so; if there's no prompt, say **continue**.
    To avoid these prompts, see [Allow reasonBoard's tools once](configuration.md#allow-reasonboards-tools-once).
  - If the agent works on something for over a minute, the pill stays grey and the strip suggests looking at its
    terminal, for the same reason.
  - Green with a check, "Decided · you can close this tab" (or "Stopped", "Closed"), once the
    decision is closed.
  - A countdown after "waiting for you", only if a timeout is configured.
- **Linked editor**: the editor that project references open (Zed, VS Code, Cursor, JetBrains IDEs…). The choice applies to every open reasonBoard tab. It only appears when the page has a reference that can be opened, and shows up as soon as one does (for example when a deep dive's files or an answer with a file path arrive).
- **Docs**: opens the [guide](https://karin210.github.io/reasonBoard-website/guide) in a new tab.

### Help

The **?** inside a control opens the part of the [guide](https://karin210.github.io/reasonBoard-website/guide) that
explains it, in a new tab, in English or Spanish like the page. There is one for the status pill, the linked editor, your
choice, **Stop task**, **Submit decision**, the **Discussion** button, the discussion's topics,
**Start topic** and the context picker.

## Header

The decision title (always a sentence, never a question) and its context. The context sits in its own box under a
**Context** heading, set apart from the title, and is rendered as Markdown: headings, lists, bold, italics, code, quotes and code
blocks. Long context collapses, fading out at the bottom of the box, behind **Show full context** (below the
box) so the options stay on the first screen.

The agent's **recommendation** appears as a blue callout naming the option (its card has a **Recommended** tag in the same blue), in a column
beside the title and context (below them on narrow screens). It's never preselected.

## Project references

Files, functions and types the agent mentions are clickable when they're real:

- **Files** (`app/stores/auth.ts`, `auth.ts:42`) open in your editor, at the line when one is given.
  Partial paths work when they match exactly one file in the project.
- **Functions and types** (`ensureReady()`, `RequireUid`) open where they are **defined**. reasonBoard looks up
  the definition in the project's source files.
- **Folders** (`app/stores/`) copy their path when clicked. Opening a folder in an editor would open a new
  workspace window.

Linked references are shown in orange with an underline. Library methods, routes and anything
not found in the project stay plain. The first time, your browser asks whether to open the editor: tick
"always allow" to skip that afterwards.

## Option cards

Each card shows:

- the name, a summary, and tags (*Recommended*, *New* or *Updated* when the agent changed it during the discussion);
- badges for **effort**, **risk** and **reversibility**, coloured by level;
- **weighted fit**, the option's scores weighted by criterion importance, as a percentage;
- pros (+) and cons (−);
- a **Dive into →** link that opens the option in its own tab, with the deep dive's status next to it (*Preparing deep dive…*, *Deep dive ready*). See [Deep dive](deep-dive.md).

The cards are for reading and comparing: you choose in the [decision bar](#decision-bar). The card of the option
chosen there is outlined and tagged *Your choice*, its column in the matrix is highlighted, and the diagram and the
overview's tabs switch to it.

## Overview

Below the option cards, the agent composes the sections that best compare **these** options, in the order
that matters for this decision. A monorepo question might show the repository tree per option, then the CI
diagram, then how an endpoint change flows; a performance question might lead with metrics; a library question might
show the same few lines of your code today and with each option. The blocks are
the same as on the [deep-dive pages](deep-dive.md#what-the-page-shows):

- a block can show **one thing for all options** (a cost chart with a series per option, a note);
- or **one per option, as tabs** (with a *Today* tab when the agent sent the current state). The tabs
  follow the option you choose in the decision bar.

The comparison and the diagram below are part of the overview: the agent places them where they belong and
names their sections. There isn't always a diagram: the agent includes one when the options change the parts of the
system or how they connect, and otherwise picks something clearer.

Ask in the discussion, from this page, for another chart, diagram or table, and the agent adds it to the
end of the overview. It gets a **New** tag and fades in; the rest of the page stays as it was. See
[Asking for new UI](discussion.md#asking-for-new-ui).

### Before you start

What applies **whatever you pick** (prerequisites, setup, warnings) goes **above** the option cards, right
after the recommendation, so you read it before comparing. The agent marks those sections with
`placement: "before"`. They show one thing for everyone: no per-option tabs, no comparison or diagram.

## Comparison

A matrix of criteria × options:

- Each criterion shows its importance (●●●○○).
- Each cell shows a 1–5 score with the agent's one-line note.
- The best score in each row has a ring, and the bottom row shows the weighted fit.

It only appears when the agent sent criteria and scores.

## Diagram

The agent names this section after what the diagram shows (*Service topology*, *CI pipeline*, *Module
dependencies*…); it's *Architecture* by default. Tabs for **Today** and each option that has a topology. The
agent sends each option's diagram as changes to today's, and reasonBoard draws the full graph.

| In the diagram | Meaning |
|---|---|
| Green box with **+** | Added by this option |
| Amber box with **~** | Modified |
| Red dashed, struck-through box | Removed |
| Green line | A connection that doesn't exist today |
| Red dashed line | A connection that exists today but not in this option |

The line under the heading summarises the change, for example
`vs today: 2 added · 4 modified · 1 removed · 6 new / 6 dropped connections`.
**Show dropped connections** toggles the red lines. Dropped connections of a removed node are always hidden,
because the struck-through node already says it.

### Size and zoom

This applies to every diagram: this one, and the graphs and sequence diagrams in the overview and the deep dives.

- A diagram shrinks to fit the page only while its smallest text stays at 11 px or more. Past that, it scrolls
  sideways. Next to other blocks, a diagram that doesn't fit its column gets the whole row.
- Zoom with the **−** and **+** buttons, **Ctrl + scroll** (or a trackpad pinch), or the `+` and `-` keys when the
  diagram has the focus. Zooming out goes down to the whole width, whatever the text size.
- Drag to move around. The percentage button, or `0`, goes back to the default size.

## Saving sections as images

Every section (the comparison, the diagram, each overview section, and each section of a deep dive) has two
small buttons next to its title, shown when you point at the section: **Copy as image** puts a PNG on the
clipboard, ready to paste into a chat or a document, and **Download PNG** saves it. In a section with several
blocks, each block has the same buttons in its top-right corner, to export it on its own.

The image is drawn at twice the screen resolution, in the page's current light or dark theme. It shows the
whole content: a diagram at its natural size (whatever the zoom), and a wide table or a long file tree
in full, without scrollbars. Buttons such as the zoom controls are left out. Per-option tabs show the tab
that is selected, as on the page. The file is named after the section or block, for example
`comparison.png`.

The button turns into a green check when it's done, and red if the browser refused. Copying needs a browser
that can put images on the clipboard; where it can't, use **Download PNG**. A browser that can't turn the
picture into a PNG (older Safari) downloads it as an `.svg` instead. See
[Troubleshooting](development.md#troubleshooting).

## Discussion panel

The **Discussion** button in the bottom-right corner opens a full-height panel on the right. It shows a
badge when there are answers you haven't read. On wide screens the page shifts left so you can read the
options next to the conversation.

- **Topics are tabs.** Each topic is its own thread. **+ New topic** starts one, and offers example questions
  built from your options.
- **The topic title is optional.** Leave it empty and it's named from your question ("auto-named"). The
  agent may then give it a better title.
- **Cancel** under a message you sent withdraws it, as long as it hasn't been answered.
- **Point at what you mean.** The button next to **Send** works like the browser inspector's element
  picker. Hover the page: the element under the pointer is highlighted (margin, border, padding and
  content). Click to add a short key for it to the top of your message (`Reference: #3`), or drag over
  text to point at just that text. What the key points at is sent along with the message, in the page's own
  words, then what it shows, for example `[Comparison › row “Migration cost” › column “Migrate to jotai”] “2”`.
  The agent then suggests two questions about it, under a heading right above the topic and message boxes:
  one click puts a question in the message, unsent. The keys walk the page like the Elements panel:
  <kbd>←</kbd> parent, <kbd>→</kbd> child (back down the path you came up), <kbd>↑</kbd> <kbd>↓</kbd>
  previous and next, <kbd>Enter</kbd> adds, <kbd>Esc</kbd> cancels. While you point, clicks don't
  follow links. The panel and the decision bar are left out: over them the pointer looks
  and works as usual, so the button turns the picker off again. On narrow screens the panel steps aside until you're done.
- **Ask for new UI.** Each message says which page you wrote it on (shown in the thread, e.g. "on the deep
  dive of *Migrate to jotai*"). A chart, diagram or table you ask for goes on that page; another option to
  assess goes on the decision page. See [Asking for new UI](discussion.md#asking-for-new-ui).
- <kbd>Ctrl</kbd>+<kbd>Enter</kbd> sends, and <kbd>Esc</kbd> closes the panel.
- The footer shows how many questions you have left (12 per decision).

How answers, queueing and revisions work: [Discussion](discussion.md).

## Decision bar

The final step, and the only place to finish. It's pinned at the bottom of every page of the decision, the deep
dives included, and tinted so it isn't mistaken for the discussion panel's message box
beside it. A line at its top says how to finish:

- **Record decision**: on by default. Turn it off and the agent writes no [decision record](#decision-record) for this decision; the
  **Why?** box folds away, and what you wrote there comes back if you turn it on again. It applies to this decision only.
- **Why? (optional)**: your reason, as short as you like (up to 2,000 characters). It goes to the agent with your choice, for
  the [decision record](#decision-record), and is shared by the decision's tabs too.
- **Your choice**, then **Submit decision**: pick an option from the list and send it to the agent. The choice is
  shared by the decision's tabs, so you can pick on one page and confirm on another. See
  [Deciding from a deep dive](deep-dive.md#deciding-from-a-deep-dive).
- **Stop task**: tells the agent to stop working on the whole task, without choosing. It needs two clicks: the first
  turns it red ("Click again to stop"), and it resets by itself after 4 seconds.

If none of the options fit, tell the agent so in its chat: once you confirm, it closes the view without
recording a choice. To drop the work altogether, use **Stop task**.

## Decision record

Once you choose, in the view or in the chat, the agent is told to document the decision (an ADR) in your project right away:

- **Where:** wherever your project keeps its decision records, with their naming, numbering and template. If the agent finds
  no convention, it writes a Markdown file in the documentation folder (usually `docs/`), and creates `docs/` if there is none.
- **Why:** the agent builds the reasoning on what you wrote and develops it for your project, without quoting you or saying it came
  from you. If you left it empty, the record explains the choice from the comparison and doesn't mention that there was no reason.
- **The rest, in short:** the other criteria that weighed most, the trade-offs you accepted, and why not the other options.
- **Revisiting a decision:** the old record isn't rewritten. The agent writes a new one, marks the old one as superseded and links
  them, unless your project does it another way.

With **Record decision** off in the bar, nothing is recorded. If you decide in the chat instead of the view, tell the agent there
that you don't want a record: the switch only counts when you submit from the view.

If you end without choosing (**Stop task**, or declining in the chat), nothing is recorded.

reasonBoard itself writes no files: the agent does, with its usual permissions.

## Before building

Submitting a decision doesn't start the work. If the option you chose is different from what your project has today, the agent
writes the record (unless you turned it off), says what it would change first, and asks in its chat whether to start. It changes no code, configuration or
dependencies until you say yes there. If you chose to keep things as they are, there is nothing to build, so it doesn't ask.

This is an instruction to the agent, like the rest of what reasonBoard sends it: your agent's own permissions still apply.

## After it closes

When you confirm, the decision bar turns into the answer, right where you clicked: **Decision sent:
*option*** and "The agent has it. It documents the decision, and asks you in its chat before changing your project" (without the
part about documenting it if you turned the record off). If the agent wasn't waiting on the page (after Esc,
say), it's **Decision saved: *option*** and a line saying to say **continue** to it in your terminal. Either
way, the last line is in bold: **You can close this tab and continue with the agent in your terminal.** The
status pill says it too ("Decided · you can close this tab"), the label above the title changes from
"Decision needed" to "Decided", the controls are disabled, and the discussion stays readable.

**Stop task** ends the same way, with **Task stopped** in the bar.

The agent also says it in its chat: one line that it got your decision and the view is closed (or that
it stopped). Then it writes the [decision record](#decision-record) and, if your choice changes the project,
[asks before building](#before-building).

Other endings show a banner at the top: **Decided in the terminal: *option*** (or
**Dismissed in the terminal**) if you answered in the chat, with the card showing which option it was; and
**reasonBoard has stopped** if the agent session that opened the page ended. The page notices that within a few
seconds, or as soon as you try to send something, and tells you to give your answer in the agent's chat
instead. The agent is told the same: if a reasonBoard call fails because the server stopped, it says so in the
chat and asks for your choice there.
