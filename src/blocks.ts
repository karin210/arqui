import * as z from 'zod/v4';
import { Change, checkGraph, formatIssues, Id, Level, lineCount, RelPath } from './common.js';

// Deep-dive pages are composed from a catalog of generic blocks. Blocks are named after the SHAPE of
// their data (graph, tree, sequence, table...), not a topic, so they cover any engineering area:
// a CI pipeline is a `graph`, a repo layout a `tree`, a DB schema `entities`, a protocol a `sequence`.
//
// Token budget: the MCP input schema only says "block: { kind, data }". The per-kind specs below are
// sent to the agent in the question result, and only when it needs them (see index.ts), then every
// block is validated here with readable errors.
//
// Each deep dive brings its OWN layout (sections of blocks, most important first), built for what that
// option needs: options of one decision can get different pages.

const short = (n: number) => z.string().min(1).max(n);
const Ch = Change.optional();

const GraphNode = z.object({ id: Id, label: short(48), kind: z.string().max(16).optional(), change: Ch });
const GraphEdge = z.object({ from: Id, to: Id, label: z.string().max(32).optional(), change: Ch });

const Hunk = z
  .object({
    startLine: z.number().int().min(1).max(100_000),
    endLine: z.number().int().min(0).max(100_000),
    label: z.string().max(80).optional(),
    content: z
      .string()
      .max(6000)
      .refine((s) => lineCount(s) <= 60, { message: 'at most 60 lines per hunk: show only the part that changes' }),
  })
  .superRefine((h, ctx) => {
    if (h.endLine < h.startLine - 1)
      ctx.addIssue({ code: 'custom', path: ['endLine'], message: 'endLine must be >= startLine (or startLine - 1 to insert without replacing)' });
  });

const FileChange = z
  .object({
    path: RelPath,
    status: z.enum(['new', 'edited', 'moved', 'moved-edited', 'removed']),
    from: RelPath.optional(),
    hunks: z.array(Hunk).min(1).max(3).optional(),
    content: z
      .string()
      .max(8000)
      .refine((s) => lineCount(s) <= 80, { message: 'at most 80 lines: show the main part of the new file' })
      .optional(),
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
    c.hunks?.forEach((h, i) => {
      const prev = c.hunks![i - 1];
      if (prev && !(h.startLine > prev.endLine && h.startLine > prev.startLine))
        ctx.addIssue({ code: 'custom', path: ['hunks', i, 'startLine'], message: 'hunks must be in file order and must not overlap' });
    });
  });

const WireScreen = z.object({
  blocks: z
    .array(
      z.object({
        kind: z.enum(['header', 'nav', 'text', 'input', 'button', 'list', 'card', 'image', 'tabs', 'form', 'toast', 'modal']),
        label: short(40),
        change: Ch,
      })
    )
    .min(1)
    .max(10),
});

const codeText = (max: number) =>
  z
    .string()
    .max(4000)
    .refine((s) => lineCount(s) <= max, { message: `at most ${max} lines` });

// ---------- the catalog ----------

export const BLOCKS = {
  impact: {
    schema: z
      .array(z.object({ dimension: short(32), score: z.number().int().min(-2).max(2), note: short(110) }))
      .min(2)
      .max(10),
    spec:
      'diverging bars, -2 much worse..+2 much better vs today. Rate THIS project after adopting the option, not a library it pulls in ' +
      '(maintainability = how easy the project\'s own code is to change; package health goes in risks). Pick the dimensions that matter here. ' +
      '[{"dimension":"Performance","score":1,"note":"one line why"}]',
  },
  metrics: {
    schema: z
      .array(
        z.object({
          label: short(40),
          unit: z.string().max(12).optional(),
          today: z.number().optional(),
          after: z.number(),
          better: z.enum(['lower', 'higher']),
          note: z.string().max(80).optional(),
        })
      )
      .min(1)
      .max(8),
    spec: 'numbers today vs with this option (latency, cost, build time, binary/bundle size, memory...). Say "estimate" in note when it is one. [{"label":"p95 latency","unit":"ms","today":180,"after":120,"better":"lower","note":"estimate"}]',
  },
  chart: {
    schema: z
      .object({
        unit: z.string().max(12).optional(),
        series: z.array(short(24)).min(1).max(3),
        items: z.array(z.object({ label: short(32), values: z.array(z.number()).min(1).max(3) })).min(1).max(12),
      })
      .superRefine((c, ctx) =>
        c.items.forEach((it, i) => {
          if (it.values.length !== c.series.length)
            ctx.addIssue({ code: 'custom', path: ['items', i, 'values'], message: `needs one value per series (${c.series.length})` });
        })
      ),
    spec: 'grouped bars, 1-3 series. {"unit":"$/month","series":["today","option"],"items":[{"label":"10k users","values":[40,65]}]}',
  },
  graph: {
    schema: z
      .object({ caption: z.string().max(140).optional(), nodes: z.array(GraphNode).min(1).max(24), edges: z.array(GraphEdge).max(40).default([]) })
      .superRefine((g, ctx) => checkGraph(g, ctx)),
    spec:
      'boxes and arrows, drawn top-down: data flow, dependencies, pipeline, deployment, state machine, mental model. kind is a short free word shown on the box (service, queue, db, job, device...). ' +
      'change marks how it differs from today. kind is a short word; keep "external" (outside the system) in English in any language. {"caption":"...","nodes":[{"id":"api","label":"API","kind":"service","change":"modified"}],"edges":[{"from":"api","to":"db","label":"SQL","change":"added"}]}',
  },
  tree: {
    schema: z.object({
      caption: z.string().max(140).optional(),
      items: z.array(z.object({ path: short(120), change: Ch, note: z.string().max(60).optional() })).min(1).max(60),
    }),
    spec: 'a hierarchy written as slash paths (parents are implied): repo/packages layout, module tree, resources, config. {"items":[{"path":"apps/web","change":"added"},{"path":"packages/shared/types","note":"moved from web"}]}',
  },
  sequence: {
    schema: z
      .object({
        caption: z.string().max(140).optional(),
        participants: z.array(z.object({ id: Id, label: short(24) })).min(2).max(8),
        messages: z
          .array(z.object({ from: Id, to: Id, label: short(48), change: Ch, note: z.string().max(80).optional() }))
          .min(1)
          .max(24),
      })
      .superRefine((s, ctx) => {
        const ids = new Set(s.participants.map((p) => p.id));
        s.messages.forEach((m, i) => {
          for (const end of ['from', 'to'] as const)
            if (!ids.has(m[end])) ctx.addIssue({ code: 'custom', path: ['messages', i, end], message: `"${m[end]}" is not a participant id` });
        });
      }),
    spec: 'interactions over time: request path, auth/handshake, protocol, retries, CI/deploy hand-offs. {"participants":[{"id":"app","label":"Mobile app"},{"id":"api","label":"API"}],"messages":[{"from":"app","to":"api","label":"POST /login","change":"modified"}]}',
  },
  entities: {
    schema: z
      .object({
        entities: z
          .array(
            z.object({
              id: Id,
              name: short(32),
              change: Ch,
              fields: z.array(z.object({ name: short(32), type: z.string().max(24).optional(), change: Ch })).max(12).default([]),
            })
          )
          .min(1)
          .max(10),
        relations: z
          .array(z.object({ from: Id, to: Id, label: z.string().max(24).optional(), cardinality: z.enum(['1-1', '1-n', 'n-n']).optional() }))
          .max(20)
          .default([]),
      })
      .superRefine((e, ctx) => {
        const ids = new Set(e.entities.map((x) => x.id));
        e.relations.forEach((r, i) => {
          for (const end of ['from', 'to'] as const)
            if (!ids.has(r[end])) ctx.addIssue({ code: 'custom', path: ['relations', i, end], message: `"${r[end]}" is not an entity id` });
        });
      }),
    spec: 'data model: tables, documents, message/event schemas, API resources. {"entities":[{"id":"order","name":"Order","fields":[{"name":"status","type":"enum","change":"added"}]}],"relations":[{"from":"user","to":"order","cardinality":"1-n"}]}',
  },
  table: {
    schema: z
      .object({ columns: z.array(short(24)).min(2).max(6), rows: z.array(z.array(z.string().max(80))).min(1).max(20) })
      .superRefine((t, ctx) =>
        t.rows.forEach((r, i) => {
          if (r.length !== t.columns.length) ctx.addIssue({ code: 'custom', path: ['rows', i], message: `needs ${t.columns.length} cells` });
        })
      ),
    spec: 'anything tabular: endpoints, compatibility, ownership, config, feature support. First column labels the row. {"columns":["Service","Owner","Deploys"],"rows":[["api","backend","on merge"]]}',
  },
  timeline: {
    schema: z.array(z.object({ phase: short(40), note: z.string().max(80).optional() })).min(1).max(8),
    spec: 'implementation phases in order, with no durations or dates. [{"phase":"Spike","note":"prove persist works"}]',
  },
  risks: {
    schema: z.array(z.object({ risk: short(80), likelihood: Level, impact: Level, mitigation: z.string().max(100).optional() })).min(1).max(8),
    spec: 'likelihood x impact matrix, including the health of anything it pulls in (unmaintained, deprecated). [{"risk":"...","likelihood":"medium","impact":"high","mitigation":"..."}]',
  },
  files: {
    schema: z
      .array(FileChange)
      .min(1)
      .max(4)
      .superRefine((list, ctx) => {
        const seen = new Set<string>();
        list.forEach((c, i) => {
          if (seen.has(c.path)) ctx.addIssue({ code: 'custom', path: [i, 'path'], message: `"${c.path}" is listed twice` });
          seen.add(c.path);
        });
      }),
    spec:
      'the MAIN project files that change (max 4), shown next to today\'s code read from disk. status new|edited|moved|moved-edited|removed. ' +
      'edited/moved-edited: hunks (max 3, <=60 lines) using the REAL line numbers of the current file (of "from" when moved; endLine=startLine-1 inserts). new: content (<=80 lines). moved*: from. ' +
      '[{"path":"src/db.ts","status":"edited","hunks":[{"startLine":10,"endLine":14,"label":"Pool","content":"..."}]},{"path":"src/q.ts","status":"new","content":"..."}]',
  },
  code: {
    schema: z.object({ language: z.string().max(16).optional(), caption: z.string().max(80).optional(), before: codeText(40).optional(), after: codeText(40) }),
    spec: 'an illustrative snippet not tied to one file (API usage, config, query, CLI), optionally before/after, <=40 lines each. {"language":"yaml","caption":"...","before":"...","after":"..."}',
  },
  wireframes: {
    schema: z
      .array(z.object({ screen: short(40), note: z.string().max(120).optional(), before: WireScreen.optional(), after: WireScreen }))
      .min(1)
      .max(3),
    spec:
      'ONLY when users would see something different: 1-3 example screens, top-to-bottom blocks (kind header|nav|text|input|button|list|card|image|tabs|form|toast|modal). ' +
      '[{"screen":"Sign in","before":{"blocks":[{"kind":"input","label":"Email"}]},"after":{"blocks":[{"kind":"button","label":"Passkey","change":"added"}]}}]',
  },
  steps: {
    schema: z
      .array(
        z.object({
          title: short(40),
          summary: z.string().max(140).optional(),
          steps: z
            .array(z.object({ label: short(48), actor: z.string().max(16).optional(), change: Ch, note: z.string().max(80).optional() }))
            .min(2)
            .max(12),
        })
      )
      .min(1)
      .max(6),
    spec: 'ordered flows, one tab each: user journeys, migration/rollout runbooks, release or on-call procedures. actor is a short word (user, system, CI, ops); keep user and system in English in any language: the page styles and translates them. [{"title":"Release","steps":[{"label":"Tag","actor":"dev"},{"label":"Canary","actor":"CI","change":"added"}]}]',
  },
  areas: {
    schema: z.array(z.object({ area: short(48), size: z.enum(['small', 'medium', 'large']), files: z.number().int().min(0).max(999).optional() })).min(1).max(10),
    spec: 'which parts of the codebase change and how much. [{"area":"src/db","size":"large","files":6}]',
  },
  text: {
    schema: z.object({ tone: z.enum(['info', 'warning']).default('info'), markdown: short(600) }),
    spec: 'a short note (markdown, <=600 chars) for what fits no other block. {"tone":"warning","markdown":"..."}',
  },
} as const;

export type BlockKind = keyof typeof BLOCKS;
export const BLOCK_KINDS = Object.keys(BLOCKS) as [BlockKind, ...BlockKind[]];

export const MAX_DIVE_BLOCKS = 12;
export const MAX_DIVE_SECTIONS = 8;

/**
 * Deep dives come in parts, so the developer sees the first section while the agent writes the rest. The first
 * part is small on purpose: asked for a whole page, agents research and plan all of it before they send anything.
 */
export const STREAM_DIVES =
  'Send it in two calls. FIRST, right away: one short section with a single block, with "more":true (the page shows it at once; the developer is waiting). ' +
  'Write it from what you already know from researching this decision: no new research, and do not plan the rest of the page yet. ' +
  'THEN read the code you need and send the remaining sections in one more call without "more". Each part adds its sections after the earlier ones; benefits go in the first part.';

/** The page draws these itself (renderPrior in ui/dive.js): they don't count towards the agent's blocks. */
export const DIVE_SHOWS =
  "The page already shows this option's pros, cons and criteria scores above your sections: do not repeat them, use your blocks for what the decision page does not say.";

/** The developer wants no timeframes: the agent is told so wherever it writes content. */
export const NO_TIME_ESTIMATES =
  'Never estimate how long the work takes (no hours, days, weeks, sprints or dates); measured durations like build time or latency are fine.';

const BlockInput = z.object({
  kind: z.enum(BLOCK_KINDS),
  title: z.string().max(48).optional(),
  data: z.unknown().describe('Shaped per kind: see the question result'),
});

/**
 * What the agent sends per option: its page layout with each block's data inline. It may come in
 * parts: `more: true` says more sections follow, and the page shows these right away; each part
 * adds its sections after the earlier ones, and the last part leaves `more` out.
 */
export const DeepDiveInput = z
  .object({
    optionId: Id,
    benefits: z.array(short(60)).min(1).max(6).optional().describe('Main benefits as chips of 2-6 words. Required in the first part'),
    more: z.boolean().optional().describe('true: more sections follow in a later call (the page shows these now). Leave it out on the last part'),
    add: z.boolean().optional().describe('true: add these sections at the end of the deep dive already shown, instead of replacing it (benefits optional)'),
    sections: z
      .array(z.object({ title: short(40), blocks: z.array(BlockInput).min(1).max(3).describe('2-3 are shown side by side') }))
      .min(1)
      .max(MAX_DIVE_SECTIONS)
      .describe('This page (or this part of it), built for what THIS option needs; most important first'),
  })
  .superRefine((d, ctx) => {
    const blocks = d.sections.flatMap((s) => s.blocks);
    if (blocks.length > MAX_DIVE_BLOCKS)
      ctx.addIssue({ code: 'custom', path: ['sections'], message: `at most ${MAX_DIVE_BLOCKS} blocks in total (${blocks.length}): keep what matters most` });
    if (blocks.filter((b) => b.kind === 'files').length > 1) ctx.addIssue({ code: 'custom', path: ['sections'], message: 'at most one "files" block' });
  });
export type DeepDiveInput = z.infer<typeof DeepDiveInput>;

export interface DiveBlock {
  kind: BlockKind;
  title?: string;
  data: unknown; // validated against its kind, defaults applied
}
export interface DeepDive {
  optionId: string;
  benefits: string[];
  sections: { title: string; blocks: DiveBlock[] }[];
  more?: boolean; // a part: more sections follow
  add?: boolean; // sections added to the page already shown (the developer asked for them)
}

/** Validate every block's data against its kind. Returns the parsed dive, or readable errors plus the kinds that failed. */
export function validateDive(dive: DeepDiveInput, prefix: string): { ok: true; dive: DeepDive } | { ok: false; errors: string[]; kinds: BlockKind[] } {
  const errors: string[] = [];
  const kinds = new Set<BlockKind>();
  const sections = dive.sections.map((sec, i) => ({
    title: sec.title,
    blocks: sec.blocks.map((b, j) => {
      const r = BLOCKS[b.kind].schema.safeParse(b.data);
      if (!r.success) {
        errors.push(...formatIssues(r.error.issues, `${prefix}.sections[${i}].blocks[${j}] (${b.kind}).data`));
        kinds.add(b.kind);
      }
      return { kind: b.kind, ...(b.title ? { title: b.title } : {}), data: r.success ? r.data : null };
    }),
  }));
  return errors.length
    ? { ok: false, errors, kinds: [...kinds] }
    : { ok: true, dive: { optionId: dive.optionId, benefits: dive.benefits ?? [], sections, ...(dive.more ? { more: true } : {}), ...(dive.add ? { add: true } : {}) } };
}

// ---------- the decision page's overview ----------
// Below the option cards, the agent composes sections that compare THESE options. A block shows one
// thing for all options (`data`) or one per option as tabs (`perOption`, keys: option ids or "today").
// Two built-ins can be placed too, each alone in its section: the criteria matrix ("comparison") and
// the topology diagram ("diagram"). An unplaced comparison comes after its sections; an unplaced diagram
// is shown only when there is no section below the cards (showsDiagram in store.ts).
// A section with placement "before" goes above the option cards: only for what applies whatever is chosen
// (prerequisites, setup, warnings), so it shares its data (no tabs) and holds no built-ins.

export const BUILTIN_KINDS = ['comparison', 'diagram'] as const;
export const OVERVIEW_KINDS = [...BLOCK_KINDS.filter((k) => k !== 'files'), ...BUILTIN_KINDS] as string[] as [string, ...string[]];
export const MAX_OVERVIEW_BLOCKS = 8;

export const Overview = z
  .array(
    z.object({
      title: short(40),
      placement: z.enum(['before', 'after']).optional().describe('"before": above the option cards, for what applies whatever is chosen (the page labels it "Applies to every option"). Default "after"'),
      blocks: z
        .array(
          z.object({
            kind: z.enum(OVERVIEW_KINDS),
            title: z.string().max(48).optional(),
            data: z.unknown().optional().describe('One block for all options'),
            perOption: z.record(z.string(), z.unknown()).optional().describe('Or one per option, shown as tabs: { "<optionId>" | "today": data }'),
          })
        )
        .min(1)
        .max(3),
    })
  )
  .min(1)
  .max(6);
export type Overview = z.infer<typeof Overview>;

/** Cross-checks that need the options: per-option keys, built-ins, and every block's data. */
export function checkOverview(overview: Overview, optionIds: Set<string>, ctx: z.RefinementCtx, base: PropertyKey[]) {
  const issue = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path: [...base, ...path], message });
  let total = 0;
  const builtins = new Set<string>();
  overview.forEach((sec, i) =>
    sec.blocks.forEach((b, j) => {
      total++;
      const at = [i, 'blocks', j];
      // Above the cards only what applies whatever is chosen: comparisons belong below them.
      if (sec.placement === 'before' && ((BUILTIN_KINDS as readonly string[]).includes(b.kind) || b.perOption))
        issue(at, `a "before" section holds what applies whatever is chosen: ${b.perOption ? 'use data, not perOption' : `"${b.kind}" compares the options and goes below the cards`}`);
      if ((BUILTIN_KINDS as readonly string[]).includes(b.kind)) {
        if (builtins.has(b.kind)) issue(at, `"${b.kind}" is placed twice`);
        builtins.add(b.kind);
        if (sec.blocks.length > 1) issue(at, `"${b.kind}" must be alone in its section`);
        if (b.data !== undefined || b.perOption) issue(at, `"${b.kind}" takes no data: it shows ${b.kind === 'comparison' ? 'criteria and scores' : 'currentTopology and the option topologies'}`);
        return;
      }
      const kind = b.kind as BlockKind;
      if ((b.data === undefined) === !b.perOption) return issue(at, 'give either data (one block for all options) or perOption (one per option)');
      const entries: [string, unknown][] = b.perOption ? Object.entries(b.perOption) : [['', b.data]];
      if (b.perOption && !entries.length) issue([...at, 'perOption'], 'perOption is empty');
      let failed = false;
      for (const [key, data] of entries) {
        const path = key ? [...at, 'perOption', key] : [...at, 'data'];
        if (key && key !== 'today' && !optionIds.has(key)) issue(path, `"${key}" is not an option id (or "today")`);
        const r = BLOCKS[kind].schema.safeParse(data);
        if (!r.success) {
          failed = true;
          for (const x of r.error.issues) issue([...path, ...x.path], x.message);
        }
      }
      if (failed) issue([...at, 'kind'], `expected the ${kind} format: ${BLOCKS[kind].spec}`);
    })
  );
  if (total > MAX_OVERVIEW_BLOCKS) issue([], `at most ${MAX_OVERVIEW_BLOCKS} blocks in total (${total}): keep what compares the options best`);
}

/** Block data with its defaults applied (validated already). */
export function parseBlockData(kind: string, data: unknown): unknown {
  const b = BLOCKS[kind as BlockKind];
  return b ? b.schema.parse(data) : data;
}

// ---------- what the agent is told, only when it needs it ----------

/**
 * The visuals fit the answer. Without this, agents send a diagram for every decision; told to look at what changes
 * in the code, they send a snippet for every decision. So they start from what the developer has to understand.
 */
const PICK_VISUALS =
  'First ask what the developer must UNDERSTAND to choose between these options, then lead with the visual that shows it. Neither a diagram nor code is the default. ' +
  'How data or control moves (state, caching, events, rendering, jobs): graph, one per option with perOption, all following the SAME real action of this project ' +
  'from its trigger to its effect (e.g. add to cart > store > what re-renders), so the tabs differ only where the options do. ' +
  'What it is like to write (API, syntax, query, config): code, the same small piece of this project per option (about 5-20 lines). ' +
  'Who calls whom, and when: sequence. How much: metrics or chart. Where files go: tree. Data shapes: entities. Which parts exist or connect: graph or diagram. ' +
  'Code must show the part that differs in daily use, never installation or setup boilerplate (creating a store, a provider, a client): it looks alike in every option.';

/** Which blocks tend to explain which kind of decision. A hint, not a rule. */
const ARCHETYPES = [
  'state management, data fetching, caching, events, reactivity: graph per option (the same action through each), then metrics (re-renders, size), code (reading and updating, only if writing it differs too)',
  'other library/framework adoption: code (the same piece in each option), metrics (size, speed), risks, files, graph (only if the dependencies change)',
  'repo layout, monorepo, build: tree, graph (build/CI pipeline), metrics (build time), table (ownership), timeline',
  'services, infra, deployment, cloud: graph (topology), sequence (request path), metrics or chart (latency, cost at scale), risks',
  'databases, data models, migrations: entities, graph (data flow), steps (migration runbook), metrics, risks',
  'APIs, protocols, integrations: sequence, entities (payloads), table (endpoints), code',
  'UI/UX, frontend flows: wireframes, steps (user journeys), impact',
  'testing, CI/CD, release process: graph (pipeline), steps (procedure), metrics (duration, flakiness), table',
  'data/ML pipelines: graph, metrics (quality, latency, cost), chart, table',
  'mobile, embedded, systems, performance: graph (modules, tasks), metrics (memory, binary size, power, latency), sequence, table',
  'security, auth, compliance: sequence, graph (trust boundaries), risks, steps',
];

export function catalogText(only?: BlockKind[]): string {
  const kinds = only ?? BLOCK_KINDS;
  return kinds.map((k) => `- ${k}: ${BLOCKS[k].spec}`).join('\n');
}

export function archetypesText(): string {
  return [PICK_VISUALS, ...ARCHETYPES.map((a) => `- ${a}`)].join('\n');
}

/** What get_block_catalog returns: everything needed to compose the decision page and the deep dives. */
export function fullCatalogText(): string {
  return [
    'reasonBoard block catalog. Blocks are named after the SHAPE of their data, so any engineering area fits.',
    'DECISION PAGE (request_decision.overview, optional): sections shown below the option cards that best compare THESE options, ' +
      `most important first, max ${MAX_OVERVIEW_BLOCKS} blocks, 1-3 per section (2-3 shown side by side). ` +
      'A block is {"kind","title"?,"data"} (one for all options) or {"kind","title"?,"perOption":{"<optionId>"|"today":data}} (tabs). ' +
      'Place the built-ins where they belong, each alone in its section: {"kind":"comparison"} (criteria matrix), {"kind":"diagram"} (currentTopology and the option topologies). ' +
      'The comparison comes last if you do not place it; the diagram is shown only if you place it, so leave the topologies out when it would not help. The files kind is for deep dives only. ' +
      'What applies whatever is chosen (prerequisites, setup, warnings) goes ABOVE the cards: give that section "placement":"before" (data only, no perOption, no built-ins).',
    'DEEP DIVES (continue_decision.deepDives): one page per option, built for what that option needs: ' +
      '{"optionId","benefits":["2-6 word chips"],"sections":[{"title","blocks":[{"kind","title"?,"data"}]}]}, ' +
      `most important first, max ${MAX_DIVE_BLOCKS} blocks. ${DIVE_SHOWS} ${STREAM_DIVES}`,
    'Typical picks (hints, not rules):',
    archetypesText(),
    'Block kinds and their data:',
    catalogText(),
    'change (optional) is added|modified|removed vs today. Keep strings short: the page draws everything.',
    NO_TIME_ESTIMATES,
  ].join('\n');
}
