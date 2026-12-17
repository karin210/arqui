import * as z from 'zod/v4';

// Everything the agent sends to `request_decision`.
// The .describe() strings are the agent's instructions: the SDK turns this
// schema into the JSON Schema the agent sees, so keep them precise.

const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,40}$/, 'must be a lowercase slug, e.g. "jotai" or "auth-service"');

const Level = z.enum(['low', 'medium', 'high']);

// ---------- Topology (architecture graph) ----------

export const TopologyNode = z.object({
  id: Id,
  label: z.string().min(1).max(60).describe('Short display name, e.g. "CartStore" or "useCart()"'),
  kind: z
    .enum(['component', 'store', 'hook', 'service', 'module', 'library', 'external', 'data'])
    .default('module')
    .describe('What this node is; drives its shape/colour in the diagram'),
  change: z
    .enum(['unchanged', 'added', 'modified', 'removed'])
    .default('unchanged')
    .describe('How this node differs from the current architecture if this option is chosen'),
});

export const TopologyEdge = z.object({
  from: Id.describe('Source node id'),
  to: Id.describe('Target node id'),
  label: z.string().max(40).optional().describe('e.g. "subscribes", "imports", "HTTP"'),
});

export const Topology = z
  .object({
    nodes: z.array(TopologyNode).min(1).max(30),
    edges: z.array(TopologyEdge).max(60).default([]),
  })
  .superRefine((t, ctx) => {
    const ids = new Set<string>();
    t.nodes.forEach((n, i) => {
      if (ids.has(n.id)) ctx.addIssue({ code: 'custom', message: `duplicate node id "${n.id}"`, path: ['nodes', i, 'id'] });
      ids.add(n.id);
    });
    t.edges.forEach((e, i) => {
      for (const end of ['from', 'to'] as const) {
        if (!ids.has(e[end])) ctx.addIssue({ code: 'custom', message: `edge ${end} "${e[end]}" is not a node id`, path: ['edges', i, end] });
      }
    });
  });

// ---------- Criteria & options ----------

export const Criterion = z.object({
  id: Id,
  name: z.string().min(1).max(60).describe('e.g. "Bundle size", "Migration cost", "Team familiarity"'),
  weight: z.number().int().min(1).max(5).default(3).describe('Importance 1 (minor) to 5 (critical)'),
  description: z.string().max(200).optional(),
});

export const Score = z.object({
  criterionId: Id.describe('Must match a criteria[].id'),
  score: z.number().int().min(1).max(5).describe('1 = poor, 5 = excellent for this criterion'),
  note: z.string().max(140).optional().describe('One-line justification'),
});

export const Option = z.object({
  id: Id,
  name: z.string().min(1).max(60).describe('e.g. "Migrate to jotai"'),
  summary: z.string().min(1).max(400).describe('What choosing this option means in practice, 1-3 sentences'),
  pros: z.array(z.string().min(1).max(200)).min(1).max(8),
  cons: z.array(z.string().min(1).max(200)).min(1).max(8),
  effort: Level.describe('Implementation effort in THIS project'),
  risk: Level.describe('Risk of regressions or getting stuck'),
  reversibility: z.enum(['easy', 'moderate', 'hard']).describe('How hard it is to back out later'),
  scores: z.array(Score).max(8).default([]).describe('Optional scores against the criteria'),
  topology: Topology.optional().describe('Architecture AFTER choosing this option; mark nodes added/modified/removed'),
});

// ---------- The request ----------

export const DecisionRequest = z
  .object({
    title: z.string().min(1).max(120).describe('The question, e.g. "Global state: stay on zustand or move to jotai?"'),
    context: z
      .string()
      .min(1)
      .max(4000)
      .describe('Markdown. The problem, constraints and relevant facts from the codebase (files, sizes, pain points)'),
    criteria: z.array(Criterion).max(8).default([]).describe('Decision drivers to compare options on'),
    options: z
      .array(Option)
      .min(2)
      .max(6)
      .describe('Concrete alternatives. Include the status quo (e.g. "Stay on zustand") when it is a real option'),
    currentTopology: Topology.optional().describe('Architecture as it is today (all nodes "unchanged")'),
    recommendation: z
      .object({
        optionId: Id.describe('Must match an options[].id'),
        rationale: z.string().min(1).max(600),
      })
      .optional()
      .describe("The agent's own recommendation, if it has one. Shown to the developer, never preselected"),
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
  });

// What the browser sends when the developer clicks (validated against the request's option ids server-side).
export const DecisionSubmission = z.object({
  optionId: Id,
  rationale: z.string().max(2000).default(''),
});

// ---------- Discussion ----------

const ThreadId = z.string().regex(/^t\d{1,3}$/, 'a threadId from the question result, e.g. "t1"');

// What the browser sends when the developer asks something: a reply (threadId) or a new topic
// (no threadId; the topic title is optional and auto-generated when missing).
export const DeveloperMessage = z
  .object({
    threadId: ThreadId.optional(),
    topic: z.string().trim().min(1).max(80).optional(),
    text: z.string().trim().min(1).max(2000),
  })
  .refine((m) => !(m.threadId !== undefined && m.topic !== undefined), {
    message: 'a reply (threadId) cannot set a topic',
  });

// The developer cancels one of their messages that has not been answered yet.
export const WithdrawMessage = z.object({
  threadId: ThreadId,
  messageId: z.string().regex(/^m\d{1,5}$/),
});

// What the agent sends to continue_decision.
export const ContinueDecision = z.object({
  decisionId: z.string().regex(/^[a-f0-9]{16}$/).describe('The decisionId from the question result'),
  answers: z
    .array(
      z.object({
        threadId: ThreadId,
        answer: z
          .string()
          .min(1)
          .max(6000)
          .describe('Markdown shown to the developer. Be specific to THIS codebase: cite files, symbols, numbers'),
        topic: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .optional()
          .describe('Only for topics marked "auto-named": a short, specific title for the thread (e.g. "Persist middleware migration")'),
      })
    )
    .max(12)
    .default([])
    .describe('One answer per open question (threadId)'),
  revise: z
    .object({
      updateOptions: z
        .array(Option)
        .max(6)
        .default([])
        .describe('Full replacements for EXISTING options (same id), when an answer changes their pros/cons/scores/topology'),
      addOptions: z
        .array(Option)
        .max(4)
        .default([])
        .describe('NEW alternatives, e.g. one the developer asked about that is not listed yet'),
      recommendation: z
        .object({ optionId: Id, rationale: z.string().min(1).max(600) })
        .optional()
        .describe('Only if your recommendation changed because of the discussion'),
    })
    .optional()
    .describe('Optional changes to the options. Options cannot be removed. Changes are highlighted to the developer'),
});

export type DecisionRequest = z.infer<typeof DecisionRequest>;
export type DecisionSubmission = z.infer<typeof DecisionSubmission>;
export type DeveloperMessage = z.infer<typeof DeveloperMessage>;
export type WithdrawMessage = z.infer<typeof WithdrawMessage>;
export type ContinueDecision = z.infer<typeof ContinueDecision>;
export type Option = z.infer<typeof Option>;
export type Topology = z.infer<typeof Topology>;
