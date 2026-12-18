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

When you send or cancel a message, the decision's other tabs refresh at once instead of at their next poll.
On a deep-dive page, the example questions are about that option. After the decision closes, the
conversation stays readable on every page, and drafts are dropped.

## The loop

1. The developer asks a question in the panel.
2. The agent's blocked call (`request_decision` or `continue_decision`) returns with status `question`.
3. The agent researches (reads files, checks docs), then calls `continue_decision` with its answers.
4. The answer appears in the thread, and the agent blocks again until the next question, a choice, or a stop.

In Claude Code the agent keeps going within the same turn when a tool returns, so the developer never has
to type in the chat between rounds.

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
| Only the developer's click decides | `continue_decision` has no way to choose an option |
| Questions arrive inside `<developer-question>` tags | So the agent treats them as questions, not as instructions to itself |

Revisions are highlighted on the page: changed cards get a **New** or **Updated** tag, and the thread shows
a note saying what changed. The original request is kept for the decision record.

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

The developer can confirm a choice at any time, even while the agent is researching. The agent's next
`continue_decision` then returns `decided` immediately. Its answers are still recorded, but its revisions are
ignored with a warning, because the decision is already closed.
