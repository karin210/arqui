# Discussion

The discussion lets the developer ask questions *while reading* the options, and lets the agent answer with
the full context of the codebase, in the same browser tab.

## On every page

The **Discussion** panel is on the decision page and on every deep-dive page, and it's **one conversation**:
the same topics and messages everywhere, because they live on the server, per decision. Ask on a deep dive,
read the answer on the decision page, or the other way round.

What belongs to your browser also follows you from page to page and tab to tab (kept per decision in
`localStorage`):

- whether the panel is open, and which topic you were on;
- which answers you've read, so the unread badge clears everywhere once you've seen an answer;
- unsent drafts, per topic. A draft shows up live in the other tabs, and once it's sent it clears everywhere.
  Text you're typing in one tab is never overwritten by another tab.

**Resize the panel** by dragging its left edge (the page and the decision bar make room for it), or focus
the edge and use <kbd>←</kbd> <kbd>→</kbd> (<kbd>Shift</kbd> for bigger steps, <kbd>Home</kbd> / <kbd>End</kbd> for
the widest and narrowest). Double-click it to go back to the default width. The width runs from 340 px to
1000 px, always leaving 360 px of page in view. It's the same for every decision and kept in `localStorage`
until you change it.

When you send or cancel a message, the decision's other tabs refresh at once instead of at their next poll.
On a deep-dive page, the example questions are about that option. After the decision closes, the
conversation stays readable on every page, and drafts are dropped.

## Pointing at the page

A question is often about one thing on the page: a score, a diagram node, a risk. Instead of describing it,
use the button next to **Send** (the inspector's "select an element" icon) and point at it, the way the
browser's element picker works:

- hover the page: the element under the pointer is highlighted with its margin, border, padding and content
  boxes;
- the keys walk the page like the Elements tree: <kbd>←</kbd> parent, <kbd>→</kbd> child (back down the path
  you came up), <kbd>↑</kbd> <kbd>↓</kbd> previous and next element;
- a click or <kbd>Enter</kbd> adds the element; dragging over text adds just that text;
  <kbd>Esc</kbd>, the button again or a click back in the panel stops without adding anything.

While you point, clicks on the page do nothing else: no option gets selected, no link opens, the diagram
doesn't pan. Scrolling still works, and the highlight follows what is under the pointer.

The discussion panel and the decision bar at the bottom are left out: there is nothing in them to ask
about. Over them nothing is highlighted, the pointer looks as usual, and they work as usual: a click there
stops pointing and does what it normally does, so the button turns the picker off again.

### Suggested questions

When you pick something, a short key goes at the top of the message box right away, such as
`Reference: #3` (see [References](#references)). Right above the form (the topic and message boxes), a note
says the agent is writing the two questions you'd most likely ask about it. When its answer arrives,
usually a few seconds later, they replace the note as chips, under the heading **Suggested questions about
#3**:

- **A suggested question** goes into the message box, below the reference, where the cursor is. Nothing is
  sent until you press **Send**, so you can edit it first. The suggestions stay, so you can add the other
  one too; picking one that's already in the message selects it there.
- **−** collapses the suggestions to their heading, and **+** shows them again. They go away once you send the
  message. Or just write your own question under the reference.
- **×** dismisses the note while the agent is still writing them.

The questions come from the agent through the same loop as everything else, so they work in any client:
the pick reaches it like a question (`POST /api/decisions/<id>/question-suggestions`), and it answers with
`suggestedQuestions` in `continue_decision`, first and without research. They don't count against the
question limit (there's a separate limit of 20 picks per decision). If the agent is busy answering
something else, the note says so and the suggestions follow. If it isn't waiting on the view (after Esc,
say), the note says to write to it in the terminal. Only the latest pick matters: a newer one replaces it,
and an answer to the old one is dropped.

### References

The message only holds the key, so it stays short and readable: `Reference: #3`, then your question. What
the key points at travels with the message: where the thing is in the page's own words, then what it shows:

```
#3  [Comparison › row “Derived state ergonomics” › column “Migrate to jotai”] “5”
#4  [State architecture › tab “Stay on zustand, split stores” › node “cartStore (store) [removed]”]
#5  [Deep dive “Migrate to jotai” › Pipeline › CI per change › row “CI time per change estimate” › column “Today → with this option”] “11 min 14 min”
```

The place is built from what the agent wrote and can match: the deep dive's option, the section and block
titles, an option card and its headings (*Pros*, *Cons*), the selected tab, a table's row and column
headers, a diagram node's name. The text is cut at 300 characters.

- **Several picks** stack at the top of the message, in order, above what you typed. Keys count up per
  decision, so they never clash.
- **Delete a `Reference: #N` line** and that reference isn't sent.
- **When you send,** the message goes as `{ text, references: [{ key, context }], page }` (at most 10
  references; `page` is where you wrote it, see [Asking for new UI](#asking-for-new-ui)). The agent
  gets the question with one `<pointed ref="#3">…</pointed>` line per reference after it, and a note saying
  what such a line is (`describeQuestion`, `src/index.ts`).
- **In the thread,** your message shows its references under it (`#3 [Comparison › …] “5”`). Cancelling a
  message that wasn't delivered yet gives back its text and its references.
- **Hover a reference** (a `Reference: #N` line in the message box, the same line in a sent message, or
  its entry under the message) and what it points at is highlighted on the page in the picker's
  colours, scrolled into view if needed. Keyboard: Tab to a sent one. It works on the page it was picked on
  while that part still shows the same text; otherwise its tooltip says it isn't there. Where each key points
  (child positions from the nearest element with an id, and the start of its text: `locate` in
  `ui/picker.js`) is kept in this browser's `localStorage` only. It isn't sent to the server or the agent.

## The loop

1. The developer asks a question in the panel.
2. The agent's waiting call (`request_decision`, `continue_decision` or `wait_decision`) returns with status
   `question`.
3. The agent researches (reads files, checks docs), then calls `continue_decision` with its answers.
4. The answer appears in the thread, and the agent waits again until the next question, a choice, or a stop.
   A wait returns "still waiting" every 45 seconds or so and the agent calls `wait_decision` again.

The agent keeps going within the same turn when a tool returns, so the developer never has to type in the
chat between rounds.

## Answering in the chat

The view isn't the only place to answer. While the agent waits on the view, it keeps waiting wherever you
are: in the terminal, Slack, another tab. To talk to it in its chat, **press Esc** in the client: the wait
stops, the decision stays open, and the agent reads what you write. Before it starts waiting, the agent
says so in one line. (A message typed without Esc is delivered when the current wait returns, within
about 45 seconds, in clients that deliver messages between tool calls.)

Then, in the chat:

- **A choice** ("let's go with jotai", or "none of them"): the agent asks "Close the decision view and go
  with jotai?" and only after a yes calls `close_decision`. The view shows **Decided in the terminal**, and
  the outcome keeps the developer's own words. A no is treated like any other message.
- **"continue"** (or "back to the view"): the agent calls `wait_decision` and waits on the view again. A
  click or questions from the view meanwhile come back at once.
- **Anything else** (a question, a task): the agent answers it or does it, and **doesn't** go back to the
  view by itself, so your chat stays yours. Every such reply ends with one line saying the view is paused
  and how to go on, like: *The decision view is paused: I'm not watching it. Say "continue" to go back to
  it (what you did there reaches me then), or tell me your choice here.*

The rule for that last line is in the server instructions (`INSTRUCTIONS`, `src/index.ts`), not only in a
tool result: after Esc the agent gets no result from reasonBoard, only your next message.

While the agent isn't waiting on the view, its status pill turns amber, **Agent paused · not watching this
page**, and a strip under the top bar says that what you do there waits for the agent until you say
**continue** to it in your terminal. Questions asked there queue with the same hint, and a click is recorded
with that reminder.

When a wait returned "still waiting" and the agent didn't call again within 15 seconds, the pill says **Agent
not responding · check its terminal** instead: either its client is asking for permission, or it ended its
turn. reasonBoard can't see which, so the strip covers both. It clears as soon as the agent calls again.

The agent also stops waiting (`away`) in two cases, and then ends its turn with the same paused line.

- **The view never got your focus** in its first 30 seconds (it may not have opened, or opened behind
  another window). The line gives you the link.
- **You left the view**, only if `REASONBOARD_AWAY_GRACE_MS` is set: after that long out of the view, the chat is
  free without Esc. It's off by default, so a trip to another app never pauses the agent.

Pressing Esc while the agent waits only stops the wait: the view stays open, the same as **away**.

## Queueing

If the developer asks while the agent is still working on an earlier answer, the message is **queued**. The
thread shows "Queued…", and the message is delivered on the agent's next `continue_decision`, which then
returns right away with the queued questions instead of waiting. Several queued messages in one thread
arrive together.

## Rules for the agent

| Rule | Why |
|---|---|
| Every question the agent received must be answered before it can wait again | The developer would otherwise wait forever. A partial answer gets a reminder listing the rest, and a call with no answers at all is an error |
| A revision is all-or-nothing | If any part is invalid, nothing is applied, including the answers in that call |
| Options can be updated or added, **never removed** | The developer may be reading or asking about that option |
| The revised decision must pass the full schema validation again | The cross-reference checks still apply |
| Only the developer decides | `continue_decision` has no way to choose an option. `close_decision` records a choice the developer made in the chat, only after they confirm closing the view, with their words quoted |
| Questions arrive inside `<developer-question>` tags | So the agent treats them as questions, not as instructions to itself |

Revisions are highlighted on the page: changed cards get a **New** or **Updated** tag, and the thread shows
a note saying what changed. The original request is kept for the decision record.

## Asking for new UI

Every message carries the page it was written on: the decision page, or the deep dive of one option. Your
message in the thread says so ("on the deep dive of *Migrate to jotai*"), and the agent sees it next to the
question. That decides where what you ask for goes:

| You ask for… | On | It goes |
|---|---|---|
| A new chart, diagram, table or other block | a deep dive | That deep dive, about that option unless you say otherwise (`deepDives[].add`) |
| A new chart, diagram, table or other block | the decision page | The decision page overview (`revise.addOverview`) |
| Another option to assess | any page | The decision page (`revise.addOptions`): options live there. On a deep dive, the thread's note says so, with a link to the decision page |

The agent says in its answer what it added and where. What's added appears with a **New** tag and fades in;
what was already on the page stays as it was.

## Topics

- A topic title from the developer is kept as-is.
- Without one, the server names the topic from the first sentence of the question (cut at a word boundary)
  and marks it **auto-named**. The agent is asked to give it a short, specific title through `topic` in its
  answer. That happens once, and never for a title the developer wrote.

## Cancelling a message

Any message the developer sent that hasn't been answered yet can be cancelled:

| State of the message | What happens |
|---|---|
| Queued (the agent hasn't received it) | It's removed, the question is refunded, and its text goes back into the composer for editing. A topic left empty disappears |
| Delivered (the agent is researching it) | It's marked *cancelled*. The agent can't be interrupted, so its answer is discarded when it arrives, and the agent is told not to repeat it |
| Answered | It can't be cancelled |

## Limits

| Limit | Value |
|---|---|
| Questions per decision | 12 (refunded when a queued message is cancelled) |
| Topics per decision | 8 |
| Question length | 2000 characters |
| Topic title | 80 characters (developer), 60 (agent) |
| Answer length | 6000 characters |
| Options after revisions | 6 |

## While the developer decides

The developer can confirm a choice at any time, even while the agent is researching or away. The agent's next
`continue_decision` or `wait_decision` then returns `decided` immediately. Its answers are still recorded, but its revisions are
ignored with a warning, because the decision is already closed.
