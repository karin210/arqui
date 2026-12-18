# The decision view

The page arqui opens in the browser. It follows your system's light or dark theme.

## Top bar

- **Status pill**:
  - "Agent waiting for you": the agent is blocked on your decision.
  - "Agent is answering…": the agent is researching one of your questions.
  - A countdown, only if a timeout is configured.
- **Stop task**: tells the agent to stop working on the whole task. It needs two clicks: the first turns it
  red ("Click again to stop"), and it resets by itself after 4 seconds.

## Header

The decision title (always a sentence, never a question) and its context. The context is rendered as Markdown: headings, lists, bold, italics, code,
quotes and code blocks. Long context collapses behind **Show full context** so the options stay on the first
screen.

The agent's **recommendation** appears as a callout with a highlighted header naming the option. It's never preselected.

## Option cards

Each card shows:

- the name, a summary, and tags (*Recommended*, *New* or *Updated* when the agent changed it during the discussion);
- badges for **effort**, **risk** and **reversibility**, coloured by level;
- **weighted fit**, the option's scores weighted by criterion importance, as a percentage;
- pros (+) and cons (−);
- a **Dive into →** link that opens the option in its own tab, with the deep dive's status next to it (*Preparing deep dive…*, *Deep dive ready*). See [Deep dive](deep-dive.md).

Select a card by clicking it or pressing <kbd>1</kbd>–<kbd>6</kbd>. The cards are standard radio buttons, so <kbd>Tab</kbd> reaches the group and arrow keys move the selection. Selecting
a card also highlights its column in the matrix and switches the diagram to that option.

## Comparison

A matrix of criteria × options:

- Each criterion shows its importance (●●●○○).
- Each cell shows a 1–5 score with the agent's one-line note.
- The best score in each row has a ring, and the bottom row shows the weighted fit.

It only appears when the agent sent criteria and scores.

## Architecture

Tabs for **Today** and each option that has a topology.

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

## Discussion panel

The **Discussion** button in the bottom-right corner opens a full-height panel on the right. It shows a
badge when there are answers you haven't read. On wide screens the page shifts left so you can read the
options next to the conversation.

- **Topics are tabs.** Each topic is its own thread. **+ New topic** starts one, and offers example questions
  built from your options.
- **The topic title is optional.** Leave it empty and it's named from your question ("auto-named"). The
  agent may then give it a better title.
- **Cancel** under a message you sent withdraws it, as long as it hasn't been answered.
- <kbd>Ctrl</kbd>+<kbd>Enter</kbd> sends, and <kbd>Esc</kbd> closes the panel.
- The footer shows how many questions you have left (12 per decision).

How answers, queueing and revisions work: [Discussion](discussion.md).

## Decision bar

Pinned at the bottom: your current choice, an optional **rationale** (it goes into the record of the
decision), **Not now** (no decision; the agent should ask you in chat), and **Confirm decision**.

## After it closes

When the decision is made, dismissed, stopped, or the agent cancels, a banner explains what happened and
the controls disappear. The discussion stays readable.

If the agent session ends, the page notices within a few seconds and says the decision is no longer
available.
