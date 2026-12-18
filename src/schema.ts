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

// Unique node ids, and every edge points at an existing node.
function checkGraph(t: { nodes: { id: string }[]; edges: { from: string; to: string }[] }, ctx: z.RefinementCtx) {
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
}

export const Topology = z
  .object({
    nodes: z.array(TopologyNode).min(1).max(30),
    edges: z.array(TopologyEdge).max(60).default([]),
  })
  .superRefine(checkGraph);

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
    title: z
      .string()
      .min(1)
      .max(120)
      .refine((t) => !t.trim().endsWith('?'), {
        message: 'phrase the title as a sentence, not a question (no "?"), e.g. "Choose the global state approach: zustand or jotai"',
      })
      .describe(
        'The decision, phrased as a SENTENCE, not a question, e.g. "Choose the global state approach: zustand or jotai" or "Decide where authentication lives"'
      ),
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

// ---------- Deep dive (one option, explored on demand) ----------
// Everything is structured so the page can render it graphically: keep every string short.

const Change = z.enum(['unchanged', 'added', 'modified', 'removed']).default('unchanged');

export const FlowGraph = z
  .object({
    nodes: z.array(TopologyNode).min(1).max(24),
    edges: z
      .array(
        z.object({
          from: Id,
          to: Id,
          label: z.string().max(40).optional().describe('What flows, e.g. "JWT", "cart items", "subscribe"'),
          change: Change.describe('added / removed compared with today'),
        })
      )
      .max(40)
      .default([]),
  })
  .superRefine(checkGraph);

const WireScreen = z.object({
  blocks: z
    .array(
      z.object({
        kind: z.enum(['header', 'nav', 'text', 'input', 'button', 'list', 'card', 'image', 'tabs', 'form', 'toast', 'modal']),
        label: z.string().min(1).max(40),
        change: Change,
      })
    )
    .min(1)
    .max(10)
    .describe('Top-to-bottom blocks of a low-fidelity wireframe'),
});

// A path inside the project: relative, forward slashes, no "..".
const RelPath = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !/^([a-zA-Z]:|[\\/])/.test(p) && !p.includes('\\') && !p.split('/').includes('..') && !p.includes('\0'), {
    message: 'a path relative to the project root with forward slashes, e.g. "app/stores/cart.ts"',
  });

const lineCount = (s: string) => (s === '' ? 0 : s.replace(/\n$/, '').split('\n').length);

// One changed region of today's file: lines startLine..endLine (1-based, inclusive) become `content`.
// To insert without replacing anything, use endLine = startLine - 1. Empty content deletes the lines.
const Hunk = z
  .object({
    startLine: z.number().int().min(1).max(100_000),
    endLine: z.number().int().min(0).max(100_000),
    label: z.string().max(80).optional().describe('What this change does, e.g. "Totals become a derived atom"'),
    content: z
      .string()
      .max(6000)
      .refine((s) => lineCount(s) <= 60, { message: 'at most 60 lines per hunk: show only the part that changes' })
      .describe('The new lines that replace startLine..endLine of the current file ("" deletes them)'),
  })
  .superRefine((h, ctx) => {
    if (h.endLine < h.startLine - 1)
      ctx.addIssue({ code: 'custom', path: ['endLine'], message: 'endLine must be >= startLine (or startLine - 1 to insert without replacing)' });
  });

const FileChange = z
  .object({
    path: RelPath.describe('Where the file lives WITH this option'),
    status: z.enum(['new', 'edited', 'moved', 'moved-edited', 'removed']),
    from: RelPath.optional().describe('For moved / moved-edited only: the current path'),
    hunks: z
      .array(Hunk)
      .min(1)
      .max(3)
      .optional()
      .describe(
        'For edited and moved-edited: only the MAIN changed regions (up to 3), as line ranges of the CURRENT file (of "from" when moved). Use the real line numbers you read. The rest of the file is taken from disk'
      ),
    content: z
      .string()
      .max(8000)
      .refine((s) => lineCount(s) <= 80, { message: 'at most 80 lines: show the main part of the new file' })
      .optional()
      .describe('For new files only: the main part of the file (up to 80 lines)'),
    note: z.string().max(140).optional(),
  })
  .superRefine((c, ctx) => {
    const moved = c.status === 'moved' || c.status === 'moved-edited';
    if (moved && !c.from) ctx.addIssue({ code: 'custom', path: ['from'], message: `${c.status} needs "from" (the current path)` });
    if (!moved && c.from) ctx.addIssue({ code: 'custom', path: ['from'], message: '"from" is only for moved files' });
    const needsHunks = c.status === 'edited' || c.status === 'moved-edited';
    if (needsHunks && !c.hunks) ctx.addIssue({ code: 'custom', path: ['hunks'], message: `${c.status} needs "hunks" (the changed line ranges)` });
    if (!needsHunks && c.hunks) ctx.addIssue({ code: 'custom', path: ['hunks'], message: `${c.status} files take no "hunks"` });
    if (c.status === 'new' && !c.content) ctx.addIssue({ code: 'custom', path: ['content'], message: 'new needs "content" (the main part of the file)' });
    if (c.status !== 'new' && c.content) ctx.addIssue({ code: 'custom', path: ['content'], message: `${c.status} files take no "content" (use hunks for edits)` });
    // hunks in file order, not overlapping
    c.hunks?.forEach((h, i) => {
      const prev = c.hunks![i - 1];
      if (prev && !(h.startLine > prev.endLine && h.startLine > prev.startLine))
        ctx.addIssue({ code: 'custom', path: ['hunks', i, 'startLine'], message: 'hunks must be in file order and must not overlap' });
    });
  });

export const DeepDive = z
  .object({
  optionId: Id.describe('The option this deep dive is for (must match options[].id)'),
  benefits: z
    .array(z.string().min(1).max(60))
    .min(1)
    .max(6)
    .describe('Main benefits of going with this option, as short chips of 2-6 words'),
  impact: z
    .array(
      z.object({
        dimension: z.string().min(1).max(32).describe('e.g. "Scalability", "Security", "Performance", "Maintainability", "Debugging", "UX/UI"'),
        score: z.number().int().min(-2).max(2).describe('-2 much worse, 0 no change, +2 much better, compared with today'),
        note: z.string().min(1).max(110).describe('One short line: why'),
      })
    )
    .min(3)
    .max(10)
    .describe(
      'Impact on scalability, security, performance, maintainability, debugging, UX/UI, plus any criteria critical for THIS project. ' +
        'Each dimension rates the project after adopting the option, not a library it brings in. Maintainability = how easy the project\'s own code ' +
        'would be to understand, change and keep working; package health (unmaintained, deprecated, unpublished) goes in risks'
    ),
  dataFlow: z
    .object({ caption: z.string().max(120).optional(), graph: FlowGraph })
    .optional()
    .describe('How data moves with this option, only if it changes. Mark added/removed/modified nodes and edges'),
  mentalModel: z
    .object({ caption: z.string().max(160).optional(), graph: FlowGraph })
    .optional()
    .describe('The concepts a developer has to keep in mind with this option, only if they change'),
  uiChanges: z
    .boolean()
    .describe(
      'true ONLY if users would see or do something different (screens, components, flows). false for internal changes: state management, backend, infrastructure, refactors'
    ),
  wireframes: z
    .array(
      z.object({
        screen: z.string().min(1).max(40),
        note: z.string().max(120).optional(),
        before: WireScreen.optional(),
        after: WireScreen,
      })
    )
    .max(3)
    .default([])
    .describe('Only when uiChanges is true: 1 to 3 EXAMPLE screens whose look or flow changes. Examples only: do not try to cover every change'),
  fileChanges: z
    .array(FileChange)
    .max(4)
    .default([])
    .superRefine((list, ctx) => {
      const seen = new Set<string>();
      list.forEach((c, i) => {
        if (seen.has(c.path)) ctx.addIssue({ code: 'custom', path: [i, 'path'], message: `"${c.path}" is listed twice` });
        seen.add(c.path);
      });
    })
    .describe(
      'The MAIN files this option adds, edits, moves or removes (up to 4), paths relative to the project root. Shown as a before/after project tree; edits are shown next to the current code read from disk'
    ),
  journeys: z
    .array(
      z.object({
        feature: z.string().min(1).max(40).describe('A main user-facing feature, e.g. "Login flow", "Cart flow", "Item posting flow"'),
        summary: z.string().max(140).optional(),
        steps: z
          .array(
            z.object({
              label: z.string().min(1).max(48),
              actor: z.enum(['user', 'system']).default('user'),
              change: Change,
              note: z.string().max(100).optional(),
            })
          )
          .min(2)
          .max(12),
      })
    )
    .max(6)
    .default([])
    .describe('Customer journeys of the main features whose user flow or perception changes, as ordered steps'),
  roadmap: z
    .array(z.object({ phase: z.string().min(1).max(40), weeks: z.number().min(0.5).max(52) }))
    .max(8)
    .default([])
    .describe('Implementation phases in order, with rough effort in weeks'),
  risks: z
    .array(
      z.object({
        risk: z.string().min(1).max(80),
        likelihood: Level,
        impact: Level,
        mitigation: z.string().max(100).optional(),
      })
    )
    .max(8)
    .default([])
    .describe('Risks of going with this option, including the health of any package it brings in (unmaintained, deprecated, unpublished)'),
  codeImpact: z
    .array(
      z.object({
        area: z.string().min(1).max(48).describe('A module, folder or layer, e.g. "app/stores", "auth middleware"'),
        size: z.enum(['small', 'medium', 'large']),
        files: z.number().int().min(0).max(999).optional(),
      })
    )
    .max(10)
    .default([])
    .describe('Which parts of the codebase change, and how much'),
  })
  .superRefine((d, ctx) => {
    // "How the app would look" only exists when the UI is actually involved.
    if (!d.uiChanges && d.wireframes.length)
      ctx.addIssue({ code: 'custom', path: ['wireframes'], message: 'uiChanges is false: leave wireframes empty (users see no difference)' });
    if (d.uiChanges && !d.wireframes.length)
      ctx.addIssue({ code: 'custom', path: ['wireframes'], message: 'uiChanges is true: add 1 to 3 example wireframes' });
  });

// The browser asks for a deep dive of one option.
export const DiveRequest = z.object({ optionId: Id });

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
  deepDives: z
    .array(DeepDive)
    .max(6)
    .default([])
    .describe('Deep dives the developer requested, one per optionId. Keep text minimal: the page renders everything graphically'),
});

export type DecisionRequest = z.infer<typeof DecisionRequest>;
export type DecisionSubmission = z.infer<typeof DecisionSubmission>;
export type DeveloperMessage = z.infer<typeof DeveloperMessage>;
export type WithdrawMessage = z.infer<typeof WithdrawMessage>;
export type DeepDive = z.infer<typeof DeepDive>;
export type ContinueDecision = z.infer<typeof ContinueDecision>;
export type Option = z.infer<typeof Option>;
export type Topology = z.infer<typeof Topology>;
