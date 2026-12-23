import * as z from 'zod/v4';
import { checkOverview, DeepDiveInput, Overview } from './blocks.js';
import { checkGraph, Id, Level } from './common.js';

export { DeepDiveInput } from './blocks.js';

// Everything the agent sends to `request_decision` and `continue_decision`.
// The .describe() strings become the JSON Schema the agent sees on EVERY turn while reasonBoard is
// connected, so they stay short. Detailed guidance travels in the tool results, when it is needed.

// ---------- Topology (the diagram on the decision page) ----------

export const TopologyNode = z.object({
  id: Id,
  label: z.string().min(1).max(48),
  kind: z.string().min(1).max(16).default('module').describe('Short word shown on the box: service, db, queue, lib, job, device, external... Keep "external" in English in any language: the page styles and translates it'),
});

export const TopologyEdge = z.object({
  from: Id,
  to: Id,
  label: z.string().max(32).optional(),
});

/** Today's graph. */
export const Topology = z
  .object({
    nodes: z.array(TopologyNode).min(1).max(30),
    edges: z.array(TopologyEdge).max(60).default([]),
  })
  .superRefine((t, ctx) => checkGraph(t, ctx));

const EdgeRef = z.object({ from: Id, to: Id });

/** An option's graph, as CHANGES to today's (or the whole graph when there is no currentTopology). */
export const TopologyChange = z.object({
  nodes: z.array(TopologyNode).max(30).default([]).describe('New nodes, or changed ones (same id as today)'),
  edges: z.array(TopologyEdge).max(60).default([]).describe('New connections'),
  removeNodes: z.array(Id).max(30).default([]),
  removeEdges: z.array(EdgeRef).max(60).default([]),
});

// ---------- Criteria & options ----------

export const Criterion = z.object({
  id: Id,
  name: z.string().min(1).max(48),
  weight: z.number().int().min(1).max(5).default(3).describe('Importance 1-5'),
  description: z.string().max(120).optional(),
});

export const Score = z.object({
  criterionId: Id,
  score: z.number().int().min(1).max(5),
  note: z.string().max(100).optional(),
});

const OptionFields = {
  id: Id,
  name: z.string().min(1).max(60),
  summary: z.string().min(1).max(300).describe('What choosing it means in practice, 1-2 sentences'),
  pros: z.array(z.string().min(1).max(140)).min(1).max(6),
  cons: z.array(z.string().min(1).max(140)).min(1).max(6),
  effort: Level.describe('Relative size of the work, never a timeframe'),
  risk: Level,
  reversibility: z.enum(['easy', 'moderate', 'hard']),
  scores: z.array(Score).max(8).default([]),
  topology: TopologyChange.optional().describe('How the diagram changes with this option. Only if the decision has a diagram'),
};
export const Option = z.object(OptionFields);

/** A revision of an existing option: only the fields that change. */
export const OptionPatch = z.object({
  id: Id,
  // no defaults in a patch: a missing field must stay missing, not become [] and wipe the option's value
  ...Object.fromEntries(
    Object.entries(OptionFields)
      .filter(([k]) => k !== 'id')
      .map(([k, v]) => [k, (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional()])
  ),
}) as unknown as z.ZodType<{ id: string } & Partial<z.infer<typeof Option>>>;

// ---------- The request ----------

/** Every option's topology change must make sense against today's graph. */
function checkTopologies(r: { currentTopology?: z.infer<typeof Topology>; options: z.infer<typeof Option>[] }, ctx: z.RefinementCtx, base: PropertyKey[] = []) {
  const today = r.currentTopology;
  const todayIds = new Set(today?.nodes.map((n) => n.id));
  const todayEdges = new Set(today?.edges.map((e) => `${e.from}>${e.to}`));
  r.options.forEach((o, i) => {
    const t = o.topology;
    if (!t) return;
    const at = (...p: PropertyKey[]) => [...base, 'options', i, 'topology', ...p];
    const issue = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    const removed = new Set(t.removeNodes);
    const own = new Set<string>();
    t.nodes.forEach((n, j) => {
      if (own.has(n.id)) issue(at('nodes', j, 'id'), `duplicate node id "${n.id}"`);
      if (removed.has(n.id)) issue(at('nodes', j, 'id'), `"${n.id}" is both listed and removed`);
      own.add(n.id);
    });
    if (!today) {
      if (!t.nodes.length) issue(at('nodes'), 'without currentTopology, list the whole graph here');
      if (t.removeNodes.length || t.removeEdges.length) issue(at('removeNodes'), 'nothing to remove: there is no currentTopology');
    }
    t.removeNodes.forEach((id, j) => {
      if (!todayIds.has(id)) issue(at('removeNodes', j), `"${id}" is not a node of currentTopology`);
    });
    t.removeEdges.forEach((e, j) => {
      if (!todayEdges.has(`${e.from}>${e.to}`)) issue(at('removeEdges', j), `${e.from} -> ${e.to} is not an edge of currentTopology`);
    });
    const exists = (id: string) => own.has(id) || (todayIds.has(id) && !removed.has(id));
    t.edges.forEach((e, j) => {
      for (const end of ['from', 'to'] as const) if (!exists(e[end])) issue(at('edges', j, end), `"${e[end]}" is not a node (today's or listed here)`);
    });
  });
}

// "es", "pt-BR"... in its canonical form. It is written into the page's HTML, so nothing else may get through.
const Language = z.string().max(35).transform((v, ctx) => {
  try {
    if (/^[a-z]{2,3}(-|$)/i.test(v)) return Intl.getCanonicalLocales(v)[0]!;
  } catch {
    /* not a language code */
  }
  ctx.addIssue({ code: 'custom', message: 'use a language code such as "es" or "pt-BR"' });
  return z.NEVER;
});

export const DecisionRequest = z
  .object({
    title: z
      .string()
      .min(1)
      .max(120)
      .refine((t) => !t.trim().endsWith('?'), {
        message: 'phrase the title as a sentence, not a question (no "?"), e.g. "Choose the global state approach: zustand or jotai"',
      })
      .describe('A sentence, not a question: "Choose the repository layout: monorepo or split"'),
    language: Language.optional().describe(
      'Code ("es", "pt-BR") of the language the developer writes to you in. Write every text of the view in it; the page\'s own buttons and labels follow it. Default: English'
    ),
    context: z.string().min(1).max(2000).describe('Markdown: the problem, constraints, relevant facts from the code'),
    criteria: z.array(Criterion).max(8).default([]),
    options: z.array(Option).min(2).max(6).describe('Include the status quo when it is a real option'),
    topologyTitle: z.string().max(40).optional().describe('What the diagram shows, e.g. "Service topology", "CI pipeline", "Module dependencies"'),
    currentTopology: Topology.optional().describe('The diagram as it is today. Leave it out when the options do not change the structure'),
    overview: Overview.optional(),
    recommendation: z
      .object({ optionId: Id, rationale: z.string().min(1).max(400) })
      .optional()
      .describe('Your recommendation, if any. Never preselected'),
    projectRoot: z
      .string()
      .min(1)
      .max(500)
      .describe(
        'Absolute path of the project you researched for this decision: your working directory, or the folder the developer named if it is another repo. Deep dives read and link its files: their paths are relative to it'
      ),
  })
  .superRefine((r, ctx) => {
    const optionIds = new Set<string>();
    r.options.forEach((o, i) => {
      if (optionIds.has(o.id)) ctx.addIssue({ code: 'custom', message: `duplicate option id "${o.id}"`, path: ['options', i, 'id'] });
      optionIds.add(o.id);
    });

    const criterionIds = new Set<string>();
    r.criteria.forEach((c, i) => {
      if (criterionIds.has(c.id)) ctx.addIssue({ code: 'custom', message: `duplicate criterion id "${c.id}"`, path: ['criteria', i, 'id'] });
      criterionIds.add(c.id);
    });

    r.options.forEach((o, i) =>
      o.scores.forEach((s, j) => {
        if (!criterionIds.has(s.criterionId))
          ctx.addIssue({ code: 'custom', message: `unknown criterionId "${s.criterionId}"`, path: ['options', i, 'scores', j, 'criterionId'] });
      })
    );

    if (r.recommendation && !optionIds.has(r.recommendation.optionId))
      ctx.addIssue({ code: 'custom', message: `recommendation.optionId "${r.recommendation.optionId}" is not an option id`, path: ['recommendation', 'optionId'] });

    checkTopologies(r, ctx);
    if (r.overview) checkOverview(r.overview, optionIds, ctx, ['overview']);
  });

// What the browser sends when the developer clicks (validated against the request's option ids server-side).
export const DecisionSubmission = z.object({
  optionId: Id,
  rationale: z.string().trim().max(2000).optional(), // why, in their own words: optional in the decision bar
  record: z.boolean().optional(), // false: they turned the decision record off
});

// The browser asks for a deep dive of one option.
export const DiveRequest = z.object({ optionId: Id });

// ---------- Discussion ----------

const ThreadId = z.string().regex(/^t\d{1,3}$/, 'a threadId from the question result, e.g. "t1"');

// What the browser sends when the developer asks something: a reply (threadId) or a new topic
// (no threadId; the topic title is optional and auto-generated when missing).
// What the context picker pointed at: the message holds only "Reference: #<key>"; this says what it is.
export const MessageReference = z.object({
  key: z.string().regex(/^\d{1,6}$/),
  context: z.string().trim().min(1).max(600),
});

// The page the developer was on when they wrote: the decision page, or the deep dive of one option.
export const MessagePage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('decision') }),
  z.object({ kind: z.literal('dive'), optionId: Id }),
]);

export const DeveloperMessage = z
  .object({
    threadId: ThreadId.optional(),
    topic: z.string().trim().min(1).max(80).optional(),
    text: z.string().trim().min(1).max(2000),
    references: z.array(MessageReference).max(10).optional(),
    page: MessagePage.optional(),
  })
  .refine((m) => !(m.threadId !== undefined && m.topic !== undefined), {
    message: 'a reply (threadId) cannot set a topic',
  });

// The developer pointed at something with the context picker and wants suggested questions about it.
export const QuestionSuggestionRequest = z.object({ context: z.string().trim().min(1).max(600) });

// The developer cancels one of their messages that has not been answered yet.
export const WithdrawMessage = z.object({
  threadId: ThreadId,
  messageId: z.string().regex(/^m\d{1,5}$/),
});

const DecisionId = z.string().regex(/^[a-f0-9]{16}$/);

// What the agent sends to continue_decision.
export const ContinueDecision = z.object({
  decisionId: DecisionId,
  answers: z
    .array(
      z.object({
        threadId: ThreadId,
        answer: z.string().min(1).max(4000).describe('Markdown, specific to THIS codebase'),
        topic: z.string().trim().min(1).max(60).optional().describe('Only for auto-named topics: a short title'),
      })
    )
    .max(12)
    .default([]),
  revise: z
    .object({
      updateOptions: z.array(OptionPatch).max(6).default([]).describe('Existing options by id, with ONLY the fields that change'),
      addOptions: z.array(Option).max(4).default([]),
      recommendation: z.object({ optionId: Id, rationale: z.string().min(1).max(400) }).optional(),
      overview: Overview.optional().describe('Replaces the decision page overview'),
      addOverview: Overview.optional().describe('Sections added at the end of the decision page overview (what is there stays)'),
    })
    .optional()
    .describe('Options cannot be removed'),
  deepDives: z.array(DeepDiveInput).max(6).default([]),
  suggestedQuestions: z
    .array(
      z.object({
        requestId: z.string().regex(/^s\d{1,4}$/, 'a requestId from the question result, e.g. "s1"'),
        questions: z.array(z.string().trim().min(1).max(160)).min(1).max(2),
      })
    )
    .max(4)
    .default([])
    .describe('Questions the developer might ask about what they pointed at, one entry per requestId'),
});

// What the agent sends to wait_decision.
export const WaitDecision = z.object({ decisionId: DecisionId });

// What the agent sends to close_decision: the developer decided (or declined) in the chat, and
// confirmed that the view can close. Exactly one of optionId and declined.
export const CloseDecision = z
  .object({
    decisionId: DecisionId,
    optionId: Id.optional().describe('The option the developer chose in chat'),
    declined: z.literal(true).optional().describe('The developer declined to choose any option'),
    developerWords: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('Their chat messages that made the choice and confirmed closing the view, quoted as written'),
    rationale: z.string().max(2000).optional().describe('Their reasons, in their own words, if they gave any'),
  })
  .refine((c) => (c.optionId === undefined) !== (c.declined === undefined), { message: 'give exactly one of optionId or declined' });

export type DecisionRequest = z.infer<typeof DecisionRequest>;
export type DecisionSubmission = z.infer<typeof DecisionSubmission>;
export type DeveloperMessage = z.infer<typeof DeveloperMessage>;
export type MessageReference = z.infer<typeof MessageReference>;
export type MessagePage = z.infer<typeof MessagePage>;
export type WithdrawMessage = z.infer<typeof WithdrawMessage>;
export type ContinueDecision = z.infer<typeof ContinueDecision>;
export type Option = z.infer<typeof Option>;
export type Topology = z.infer<typeof Topology>;
export type TopologyChange = z.infer<typeof TopologyChange>;

// ---------- What the page receives ----------

export type ChangeMark = 'unchanged' | 'added' | 'modified' | 'removed';
export interface ExpandedTopology {
  nodes: { id: string; label: string; kind: string; change: ChangeMark }[];
  edges: { from: string; to: string; label?: string }[];
}

/**
 * An option's full graph from today's graph plus its changes. Removed nodes stay (struck through),
 * their edges go: the page draws today's edges that are missing here as "dropped".
 */
export function expandTopology(today: Topology | undefined, change: Partial<TopologyChange>): ExpandedTopology {
  // direct callers (preview, tests) may pass unparsed input: no defaults applied
  const t = { nodes: change.nodes ?? [], edges: change.edges ?? [], removeNodes: change.removeNodes ?? [], removeEdges: change.removeEdges ?? [] };
  if (!today) return { nodes: t.nodes.map((n) => ({ ...n, change: 'unchanged' })), edges: t.edges };
  const removed = new Set(t.removeNodes);
  const listed = new Map(t.nodes.map((n) => [n.id, n]));
  const nodes: ExpandedTopology['nodes'] = today.nodes.map((n) =>
    removed.has(n.id) ? { ...n, change: 'removed' } : listed.has(n.id) ? { ...listed.get(n.id)!, change: 'modified' } : { ...n, change: 'unchanged' }
  );
  const todayIds = new Set(today.nodes.map((n) => n.id));
  for (const n of t.nodes) if (!todayIds.has(n.id)) nodes.push({ ...n, change: 'added' });
  const key = (e: { from: string; to: string }) => `${e.from}>${e.to}`;
  const dropped = new Set(t.removeEdges.map(key));
  const edges = (today.edges ?? []).filter((e) => !dropped.has(key(e)) && !removed.has(e.from) && !removed.has(e.to));
  const have = new Set(edges.map(key));
  for (const e of t.edges) if (!have.has(key(e))) edges.push(e);
  return { nodes, edges };
}
