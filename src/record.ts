import type { Outcome, PendingDecision } from './store.js';

// What the agent is told once the developer has chosen: write the decision down in the project (an ADR).
// reasonBoard writes no files itself. The agent does, because only it can follow the project's conventions.
// This travels in the "decided" result only, so it costs no tokens before there is a decision.

const TOP_CRITERIA = 5;

/** The decision as the view last showed it (revisions applied): the agent's own copy may be outdated or summarized away. */
function shownInView(d: PendingDecision, optionId: string): string {
  const { options, criteria, recommendation } = d.request;
  const chosen = options.find((o) => o.id === optionId);
  if (!chosen) return '';
  const others = options.filter((o) => o.id !== optionId);
  const scoreOf = (o: (typeof options)[number], criterionId: string) => o.scores.find((s) => s.criterionId === criterionId);
  const scores = [...criteria]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, TOP_CRITERIA)
    .map((c) => {
      const own = scoreOf(chosen, c.id);
      if (!own) return '';
      const rest = others.flatMap((o) => {
        const s = scoreOf(o, c.id);
        return s ? [`${o.name} ${s.score}`] : [];
      });
      return `- ${c.name} (importance ${c.weight}/5): chosen ${own.score}/5${own.note ? ` (${own.note})` : ''}${rest.length ? `; ${rest.join(', ')}` : ''}`;
    })
    .filter(Boolean);
  const recommended = options.find((o) => o.id === recommendation?.optionId);
  return [
    `Decision: ${d.request.title}`,
    `Chosen: ${chosen.name}. ${chosen.summary}`,
    `Not chosen: ${others.map((o) => o.name).join('; ')}`,
    `Pros: ${chosen.pros.join('; ')}`,
    `Cons: ${chosen.cons.join('; ')}`,
    `Effort ${chosen.effort}, risk ${chosen.risk}, reversibility ${chosen.reversibility}`,
    scores.length ? `Main criteria, most important first:\n${scores.join('\n')}` : '',
    recommended ? `You recommended: ${recommended.name}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Choosing an option is not permission to build it: the agent asks first whenever the choice changes the project.
 * Only the agent can tell whether it does (it read the code), so the rule covers both cases.
 */
export const CONFIRM_BEFORE_BUILDING =
  'ASK BEFORE BUILDING. If the chosen option differs in any way from what the project has today, do not start implementing it: no code or ' +
  'configuration changes, installs or migrations. Say in a line or two what you would change first, ask the developer ' +
  'whether to start, and end your turn (after writing the record, if one is due). Start only after they say yes in the chat. Their choice, their reason, a yes to closing the view, or ' +
  'an earlier request to build it do not count as that yes. Only if the choice keeps the project as it is today is there nothing to ask: ' +
  'carry on with the rest of the task, if any. If you are not sure, ask.';

/** The instructions for recording a decision, with the developer's reasons and what the view showed. */
export function recordInstructions(d: PendingDecision, outcome: Extract<Outcome, { status: 'decided' }>): string {
  if (outcome.record === false)
    return 'NO DECISION RECORD: the developer turned it off for this decision. Do not write an ADR or any other document about it, and do not offer to.';
  const why = outcome.rationale
    ? "- Why: build the reasoning on the developer's reason above: make it the main argument, developed for this project with what in the comparison supports it. " +
      'It is input for you, not text for the record: write it in your own words, and do not quote it or say that it came from the developer.'
    : '- Why: explain the choice from the comparison. The developer added no reason, which is optional: record the decision all the same, and do not mention in the record that none was given.';
  return [
    `RECORD THE DECISION in the project (${d.projectRoot}), right away and without asking, unless you already did or they asked in chat not to have one:`,
    "- Where and how: follow the project's conventions. Look for existing decision records (ADRs) and for what its agent instructions, " +
      'contributing guide or docs say about documenting decisions, and match their place, naming, numbering, template, language and index. ' +
      'If you find no convention, write one Markdown file in its documentation folder (usually docs/); if there is none, create docs/.',
    why,
    '- Voice: a neutral record of what the project decided and why, as its team would write it. Never "the user/developer chose", "their reason" or anything about this view or conversation.',
    '- Then a compact summary of the other criteria that weighed most, for and against, including the main trade-off accepted. ' +
      "Select, don't copy the whole comparison. Name the options not chosen and, in a line each, why not.",
    d.threads.length ? '- Include what the discussion in the view settled, if it affected the choice.' : '',
    "- If it replaces a decision already recorded, don't rewrite the old record: unless the project does it otherwise, write a new one, " +
      'mark the old one as superseded and link the two.',
    'Keep it to about a page, and tell the developer where you saved it.',
    `<comparison>\n${shownInView(d, outcome.optionId)}\n</comparison>`,
  ]
    .filter(Boolean)
    .join('\n');
}
