// Open the decision view for a fixture, without an agent. Prints the outcome when you click.
// Questions asked in the Discussion panel get canned answers from a simulated agent, so the
// whole loop can be tried (and the UI developed) without Claude. With REASONBOARD_AWAY_GRACE_MS set, leaving
// the page that long makes the agent stop waiting, as a real one would; this terminal then plays its
// chat: type "continue", or "pick <optionId>" / "decline" to answer there.
// UI files are read per request: edit ui/* and just reload the page.
// Deep dives are simulated in two page layouts that between them show every block kind. Options
// alternate between them (a real agent builds each page for its option); force one with --layout=a|b.
// --lang=es plays an agent that writes in Spanish: the default example and the simulated answers are translated
// with preview.es.json (another payload stays as it is; other languages only change the page's own text).
// Usage: npm run preview -- [payload.json] [--no-open] [--layout=a|b] [--lang=es]
import { existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--no-open')) process.env.REASONBOARD_NO_OPEN = '1';
process.env.REASONBOARD_UI_LIVE = '1'; // re-read ui/* per request: edit the UI and just reload (set before importing http.js)
const file = args.find((a) => !a.startsWith('--')) ?? new URL('../examples/zustand-to-jotai.json', import.meta.url);

const { DecisionRequest, expandTopology } = await import('../dist/schema.js');
const FORCED_LAYOUT = args.find((a) => a.startsWith('--layout='))?.slice(9);
const { runDecision, continueDecision, waitDecision, closeDecision } = await import('../dist/handoff.js');
const { createInterface } = await import('node:readline');

// Parse exactly like the MCP SDK does, so defaults (e.g. node.change) are applied.
// The examples leave projectRoot out (it is machine-specific): this folder stands in for it.
const language = args.find((a) => a.startsWith('--lang='))?.slice(7);
const translate = translator(language);
const parsed = DecisionRequest.safeParse({ projectRoot: process.cwd(), ...translate(JSON.parse(readFileSync(file, 'utf8'))), ...(language && { language }) });
if (!parsed.success) {
  console.error('Invalid payload:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}

const ac = new AbortController();
process.on('SIGINT', () => process.exit(130)); // a cancelled wait leaves the decision open: just quit
// The HTTP server and heartbeat are unref'd (an MCP server lives as long as its stdin) and there is
// no timeout by default, so this standalone script must keep the event loop alive itself.
setInterval(() => {}, 1 << 30);

let { outcome, decision } = await runDecision(parsed.data, {
  projectRoot: parsed.data.projectRoot,
  signal: ac.signal,
  onReady: ({ url }) => console.log(`\nDecision view: ${url}\n(Ctrl+C to quit)\n`),
});

// The terminal plays the agent's chat while the agent is away.
const lines = [];
let onLine;
createInterface({ input: process.stdin }).on('line', (l) => (onLine ? onLine(l) : lines.push(l)));
const nextLine = () => (lines.length ? Promise.resolve(lines.shift()) : new Promise((r) => (onLine = (l) => ((onLine = undefined), r(l)))));

async function chat() {
  console.log(
    outcome.reason === 'not-opened'
      ? `\n[away] The page has not been looked at yet. Open it: ${decision.url}`
      : '\n[away] You left the page, so the agent stopped waiting (a real one ends its turn here).'
  );
  console.log(`Type here, as in the agent's chat: continue | pick <optionId> (${decision.request.options.map((o) => o.id).join(', ')}) | decline`);
  for (;;) {
    const [cmd, arg] = (await nextLine()).trim().split(/\s+/);
    if (['continue', 'c', 'continúa', 'continua'].includes(cmd)) return (await waitDecision(decision.id, { signal: ac.signal })).outcome;
    if (cmd === 'pick' || cmd === 'decline') {
      const r = closeDecision({ decisionId: decision.id, optionId: cmd === 'pick' ? arg : undefined, declined: cmd === 'decline' || undefined, developerWords: `(preview) ${cmd} ${arg ?? ''}`.trim() });
      if (r.ok) return r.outcome;
      console.log(r.error);
    } else if (cmd) console.log('continue | pick <optionId> | decline');
  }
}

// Simulated agent: answer every question after a short "research" delay; wait again after
// "still waiting"; after "away", wait for the terminal.
for (;;) {
  if (outcome.status === 'waiting') {
    outcome = (await waitDecision(decision.id, { signal: ac.signal })).outcome;
    continue;
  }
  if (outcome.status === 'away') {
    outcome = await chat();
    continue;
  }
  if (outcome.status !== 'question') break;
  for (const q of outcome.questions) console.log(`[question ${q.threadId}] ${q.topic}: ${q.text}`);
  for (const x of outcome.dives) console.log(`[deep dive] ${x.name}`);
  for (const x of outcome.suggestions ?? []) console.log(`[suggest ${x.requestId}] ${x.context}`);
  // suggestions alone come back quickly (a real agent writes them without research)
  const onlySuggestions = !outcome.questions.length && !outcome.dives.length;
  await new Promise((r) => setTimeout(r, onlySuggestions ? 1200 : 2500));
  const answers = outcome.questions.map((q) => {
    const asked = q.text.replace(/^Reference: #\d+\s*$/gm, '').trim() || q.text; // without the picker's "Reference: #N" lines
    const pointed = (q.references ?? []).map((r) => `- #${r.key} points at ${r.context}\n`).join('');
    return {
      threadId: q.threadId,
      // a real agent names auto-named topics properly; the simulation just shows the rename happening
      topic: q.autoTopic ? `${asked.split(/\s+/).slice(0, 4).join(' ')} (agent title)`.slice(0, 60) : undefined,
      answer:
        `*(simulated agent, preview mode)*\n\nYou asked about **${q.topic}**:\n\n> ${asked.split('\n')[0]}\n\n` +
        (pointed ? `What you pointed at:\n\n${pointed}\n` : '') +
        'A real agent would read the relevant files and answer here, e.g.:\n\n' +
        '- `src/stores/cart.ts` uses `persist`; in jotai that becomes `atomWithStorage`\n' +
        '- about **3 files** change\n\n```ts\nconst cartAtom = atomWithStorage("cart", []);\n```',
    };
  });
  // Demo of revisions: asking about an "alternative" makes the simulated agent add an option.
  let revise;
  const wantsAlternative = outcome.questions.some((q) => /alternativ[ea]/i.test(q.text));
  if (wantsAlternative && !decision.request.options.some((o) => o.id === 'simulated-alternative')) {
    const base = decision.request.options[0];
    revise = {
      updateOptions: [],
      addOptions: [{ ...base, id: 'simulated-alternative', name: 'Alternative from the discussion (simulated)', summary: 'Added by the simulated agent because you asked about alternatives.' }],
    };
  }
  // In parts, as a real agent sends them: the first section alone (the page shows it at once), then the rest.
  const deepDives = outcome.dives.map((x) => {
    const full = simulatedDeepDive(decision, x.optionId);
    if (x.sectionsSent) return { optionId: full.optionId, sections: full.sections.slice(x.sectionsSent) };
    return full.sections.length > 1 ? { ...full, sections: full.sections.slice(0, 1), more: true } : full;
  });
  // Demo of UI on demand: asking for a chart/graph/table adds one on the page it was asked on.
  for (const q of outcome.questions.filter((x) => /\b(graph|chart|diagram|table|gr[aá]fic[ao]|diagrama|tabla)\b/i.test(x.text))) {
    const section = { title: `Asked: ${q.text.replace(/^Reference: #\d+\s*$/gm, '').trim().slice(0, 30)}`, blocks: [{ kind: 'metrics', title: 'Simulated', data: [{ label: 'Re-renders per action', unit: 'count', today: 9, after: 3, better: 'lower' }] }] };
    const onDive = q.page?.kind === 'dive' && decision.dives.some((x) => x.optionId === q.page.optionId && x.data);
    if (onDive) deepDives.push({ optionId: q.page.optionId, add: true, sections: [section] });
    else revise = { updateOptions: [], addOptions: [], ...revise, addOverview: [...(revise?.addOverview ?? []), section] };
    const a = answers.find((x) => x.threadId === q.threadId);
    if (a) a.answer += `\n\n**I added "${section.title}" ${onDive ? 'to this deep dive' : 'to the decision page'}** (simulated).`;
  }
  if (wantsAlternative) {
    const a = answers.find((x) => outcome.questions.some((q) => q.threadId === x.threadId && /alternativ[ea]/i.test(q.text)));
    if (a) a.answer += '\n\n**I added the alternative to the decision page** (simulated).';
  }
  const suggestedQuestions = (outcome.suggestions ?? []).map((x) => simulatedSuggestions(x));
  const r = await continueDecision({ decisionId: decision.id, ...translate({ answers, revise, deepDives, suggestedQuestions }) }, { signal: ac.signal });
  if (!r.ok) {
    console.error('continue failed:', r.error);
    process.exit(1);
  }
  outcome = r.outcome;
}
console.log('Outcome:', JSON.stringify(outcome, null, 2));
// Like the MCP server (which serves 30 s more), stay up a moment so open pages can show the outcome.
setTimeout(() => process.exit(0), 6000);

// Plays an agent that writes in `lang`: every text found in preview.<lang>.json, line by line, is replaced.
// "{a}" in an entry stands for anything, translated in turn; what has no entry stays as it is (code, ids, names).
function translator(lang) {
  const url = new URL(`./preview.${lang?.split('-')[0]}.json`, import.meta.url);
  if (!existsSync(url)) return (x) => x;
  const entries = Object.entries(JSON.parse(readFileSync(url, 'utf8')));
  const exact = new Map(entries);
  const patterns = entries
    .filter(([from]) => from.includes('{a}'))
    .map(([from, to]) => [new RegExp(`^${from.replace(/[.*+?^$()[\]\\|]/g, '\\$&').replace(/\{(\w)\}/g, '(?<$1>.+)')}$`), to]);
  const line = (text) => {
    if (exact.has(text)) return exact.get(text);
    for (const [re, to] of patterns) {
      const m = re.exec(text);
      if (m) return to.replace(/\{(\w)\}/g, (_, name) => line(m.groups[name]));
    }
    return text;
  };
  const walk = (x) =>
    typeof x === 'string' ? x.split('\n').map(line).join('\n') : Array.isArray(x) ? x.map(walk) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)])) : x;
  return walk;
}

// Two questions about what was picked. A real agent writes them for the element and this decision.
function simulatedSuggestions({ requestId, context }) {
  const where = context.match(/^\[([^\]]+)\]/)?.[1].split(' › ') ?? [];
  const quoted = context.match(/“([^”]*)”\s*$/)?.[1];
  const last = (where.at(-1) ?? 'this').replace(/^\w+ “|”$/g, '');
  const subject = quoted && quoted.length <= 40 ? `“${quoted}”` : `“${last}”`;
  return {
    requestId,
    questions: [`Why does it say ${subject} here? (simulated)`.slice(0, 160), `What would change ${subject} in our code? (simulated)`.slice(0, 160)],
  };
}

// Two made-up page layouts (block ids point at the simulated data below). A real agent builds each
// option's page from the blocks that explain that option best.
// (A function: the simulation loop above runs before a const down here would be initialised.)
function layouts() {
  return {
  a: {
    sections: [
      { title: 'What changes', blocks: [{ id: 'impact', kind: 'impact' }, { id: 'perf', kind: 'metrics', title: 'Measured today, estimated after' }] },
      { title: 'Structure', blocks: [{ id: 'flow', kind: 'graph', title: 'Data flow' }, { id: 'modules', kind: 'tree', title: 'Modules' }] },
      { title: 'How the code would look', blocks: [{ id: 'files', kind: 'files' }, { id: 'usage', kind: 'code', title: 'Usage' }] },
      { title: 'Behaviour', blocks: [{ id: 'request', kind: 'sequence', title: 'Checkout request' }, { id: 'journeys', kind: 'steps', title: 'Journeys' }] },
      { title: 'How users see it', blocks: [{ id: 'screens', kind: 'wireframes' }] },
      { title: 'Plan and risks', blocks: [{ id: 'plan', kind: 'timeline' }, { id: 'risks', kind: 'risks' }, { id: 'areas', kind: 'areas', title: 'Code impact' }] },
    ],
  },
  b: {
    sections: [
      { title: 'Repository layout', blocks: [{ id: 'repo', kind: 'tree' }] },
      { title: 'Pipeline', blocks: [{ id: 'pipeline', kind: 'graph', title: 'CI and deploys' }, { id: 'ci', kind: 'metrics', title: 'CI per change' }] },
      { title: 'Cost at scale', blocks: [{ id: 'cost', kind: 'chart' }] },
      { title: 'Shared contracts', blocks: [{ id: 'types', kind: 'entities', title: 'API types' }, { id: 'owners', kind: 'table', title: 'Ownership' }] },
      { title: 'Release', blocks: [{ id: 'release', kind: 'sequence', title: 'A cross-cutting change' }, { id: 'runbook', kind: 'steps', title: 'Runbooks' }] },
      { title: 'Notes', blocks: [{ id: 'note', kind: 'text' }] },
      { title: 'Plan', blocks: [{ id: 'plan', kind: 'timeline' }, { id: 'risks', kind: 'risks' }] },
    ],
  },
  };
}

// A complete, made-up deep dive built from the option itself, so every block of the layout shows.
// A real agent reads the codebase and sends specific content instead.
function simulatedDeepDive(decision, optionId) {
  const index = decision.request.options.findIndex((x) => x.id === optionId);
  const o = decision.request.options[index];
  const name = FORCED_LAYOUT ?? (index % 2 ? 'b' : 'a');
  const heavy = o.effort === 'high' ? 2 : o.effort === 'medium' ? 1.5 : 1;
  const chips = o.pros.map((p) => p.split(/[,.;:(]/)[0].trim().split(/\s+/).slice(0, 5).join(' ')).slice(0, 5);
  const risks = o.cons.slice(0, 4).map((c, i) => ({
    risk: c.slice(0, 80),
    likelihood: ['high', 'medium', 'low', 'medium'][i],
    impact: ['medium', 'high', 'low', 'low'][i],
    mitigation: 'Simulated mitigation',
  }));
  const plan = [
    { phase: 'Spike', note: 'Simulated: prove the core idea' },
    { phase: 'Core change', note: heavy > 1 ? 'The bulk of the work' : undefined },
    { phase: 'Migrate callers' },
    { phase: 'Hardening', note: 'Tests and docs' },
  ];
  const blocks =
    name === 'b'
      ? {
          repo: {
            caption: 'Simulated',
            items: [
              { path: 'apps/web', change: 'added', note: 'was shop-web' },
              { path: 'apps/api', change: 'added', note: 'was shop-api' },
              { path: 'packages/api-types', change: 'added' },
              { path: 'packages/api-types/src/order.ts', change: 'added' },
              { path: 'apps/web/types/api.ts', change: 'removed', note: 'copied by hand today' },
              { path: '.github/workflows/ci.yml', change: 'modified' },
            ],
          },
          pipeline: {
            caption: 'Simulated: only affected apps build',
            nodes: [
              { id: 'push', label: 'git push', kind: 'event' },
              { id: 'affected', label: 'affected graph', kind: 'job', change: 'added' },
              { id: 'web', label: 'build web', kind: 'job' },
              { id: 'api', label: 'build api', kind: 'job' },
              { id: 'fly', label: 'Fly.io', kind: 'external' },
            ],
            edges: [
              { from: 'push', to: 'affected', change: 'added' },
              { from: 'affected', to: 'web', label: 'if changed', change: 'added' },
              { from: 'affected', to: 'api', label: 'if changed', change: 'added' },
              { from: 'web', to: 'fly', label: 'deploy' },
              { from: 'api', to: 'fly', label: 'deploy' },
            ],
          },
          ci: [
            { label: 'CI time per change', unit: 'min', today: 11, after: 7 * heavy, better: 'lower', note: 'estimate' },
            { label: 'PRs per feature', today: 2, after: 1, better: 'lower' },
            { label: 'Repo size', unit: 'MB', today: 180, after: 260, better: 'lower' },
          ],
          cost: { unit: '$/month', series: ['today', 'with this option'], items: [{ label: '2 devs', values: [20, 22] }, { label: '4 devs', values: [40, 38] }, { label: '10 devs', values: [100, 80 * heavy] }] },
          types: {
            entities: [
              { id: 'order', name: 'Order', fields: [{ name: 'id', type: 'uuid' }, { name: 'status', type: 'enum', change: 'modified' }, { name: 'total', type: 'money' }] },
              { id: 'line', name: 'OrderLine', change: 'added', fields: [{ name: 'sku', type: 'string' }, { name: 'qty', type: 'int' }] },
              { id: 'user', name: 'User', fields: [{ name: 'email', type: 'string' }, { name: 'legacyId', type: 'int', change: 'removed' }] },
            ],
            relations: [{ from: 'user', to: 'order', cardinality: '1-n', label: 'places' }, { from: 'order', to: 'line', cardinality: '1-n' }],
          },
          owners: { columns: ['Area', 'Owner', 'Deploys'], rows: [['apps/web', 'frontend', 'on merge'], ['apps/api', 'backend', 'on merge'], ['packages/api-types', 'both', 'with its users']] },
          release: {
            participants: [{ id: 'dev', label: 'Developer' }, { id: 'gh', label: 'GitHub' }, { id: 'ci', label: 'CI' }, { id: 'fly', label: 'Fly.io' }],
            messages: [
              { from: 'dev', to: 'gh', label: 'one PR: api + web', change: 'modified' },
              { from: 'gh', to: 'ci', label: 'run affected builds', change: 'added' },
              { from: 'ci', to: 'ci', label: 'type-check shared types', change: 'added' },
              { from: 'dev', to: 'gh', label: 'second PR in web repo', change: 'removed' },
              { from: 'ci', to: 'fly', label: 'deploy api, then web' },
            ],
          },
          runbook: [
            { title: 'Migration', steps: [{ label: 'Merge histories', actor: 'dev', change: 'added' }, { label: 'Move CI', actor: 'CI', change: 'added' }, { label: 'Archive old repos', actor: 'ops', change: 'added' }] },
            { title: 'Hotfix', steps: [{ label: 'Branch from main', actor: 'dev' }, { label: 'Build affected', actor: 'CI', change: 'modified' }, { label: 'Deploy', actor: 'CI' }] },
          ],
          note: { tone: 'warning', markdown: `*Simulated.* With **${o.name}**, Go and Node tooling share one CI config: pin both versions.` },
          plan,
          risks,
        }
      : {
          impact: [
            { dimension: 'Scalability', score: 1, note: 'Simulated: more room to grow' },
            { dimension: 'Security', score: o.risk === 'high' ? -1 : 1, note: 'Simulated: depends on the risk level' },
            { dimension: 'Performance', score: 2, note: 'Simulated: fewer re-renders' },
            { dimension: 'Maintainability', score: -1, note: 'Simulated: more moving parts to keep in sync' },
            { dimension: 'Debugging', score: -1, note: 'Simulated: one more layer to trace' },
            { dimension: 'Team effort', score: o.effort === 'high' ? -2 : o.effort === 'medium' ? -1 : 0, note: `Effort is ${o.effort}` },
          ],
          perf: [
            { label: 'Re-renders per add-to-cart', today: 38, after: Math.round(38 / (heavy * 3)), better: 'lower', note: 'estimate' },
            { label: 'Bundle size', unit: 'kB', today: 212, after: 212 + 3 * heavy, better: 'lower' },
          ],
          flow: o.topology
            ? { caption: 'Simulated: the option diagram as a data flow', ...expandTopology(decision.request.currentTopology, o.topology) }
            : { nodes: [{ id: 'ui', label: 'UI', kind: 'component' }, { id: 'core', label: o.name.slice(0, 40), change: 'added' }], edges: [{ from: 'ui', to: 'core', change: 'added' }] },
          modules: {
            items: [
              { path: 'src/stores/cart.ts', change: 'removed' },
              { path: 'src/state/cart', change: 'added' },
              { path: 'src/state/cart/totals.ts', change: 'added', note: 'derived' },
              { path: 'src/components/Cart.tsx', change: 'modified' },
            ],
          },
          files: simulatedFileChanges(o),
          usage: { language: 'ts', caption: 'Simulated', before: 'const total = useCart((s) => s.total);', after: 'const total = useAtomValue(cartTotalAtom);' },
          request: {
            participants: [{ id: 'view', label: 'CartView' }, { id: 'state', label: 'State' }, { id: 'api', label: 'API' }],
            messages: [
              { from: 'view', to: 'state', label: 'add item' },
              { from: 'state', to: 'api', label: 'POST /cart', change: 'modified' },
              { from: 'state', to: 'state', label: 'recompute totals', change: 'added', note: 'derived' },
              { from: 'view', to: 'view', label: 'useMemo totals', change: 'removed' },
              { from: 'state', to: 'view', label: 'notify subscribers' },
            ],
          },
          journeys: [
            {
              title: 'Checkout',
              summary: 'Simulated: one step fewer for returning users',
              steps: [
                { label: 'Open cart', actor: 'user' },
                { label: 'Recalculate totals', actor: 'system', change: 'modified', note: 'derived state' },
                { label: 'Re-enter address', actor: 'user', change: 'removed' },
                { label: 'Pay', actor: 'user' },
              ],
            },
            { title: 'Release', steps: [{ label: 'Merge', actor: 'dev' }, { label: 'Canary', actor: 'CI', change: 'added' }, { label: 'Rollout', actor: 'CI' }] },
          ],
          // the first option has no visible change, so its page leaves the wireframes out
          ...(index === 0
            ? {}
            : {
                screens: [
                  {
                    screen: 'Cart',
                    note: 'Simulated example',
                    before: { blocks: [{ kind: 'header', label: 'Cart' }, { kind: 'list', label: 'Items' }, { kind: 'button', label: 'Checkout' }] },
                    after: { blocks: [{ kind: 'header', label: 'Cart' }, { kind: 'list', label: 'Items' }, { kind: 'text', label: 'Live total', change: 'added' }, { kind: 'button', label: 'Checkout' }] },
                  },
                ],
              }),
          plan,
          risks,
          areas: [
            { area: 'src/stores', size: heavy > 1 ? 'large' : 'medium', files: 6 },
            { area: 'src/components', size: 'medium', files: 12 },
            { area: 'tests', size: 'small', files: 2 },
          ],
        };
  // the page: the layout's sections, each block with its data inline; blocks without data are left out
  const sections = layouts()
    [name].sections.map((sec) => ({
      title: sec.title,
      blocks: sec.blocks.filter((b) => blocks[b.id] !== undefined).map((b) => ({ kind: b.kind, title: b.title, data: blocks[b.id] })),
    }))
    .filter((sec) => sec.blocks.length);
  return { optionId, benefits: chips.length ? chips : ['Simpler code'], sections };
}

// Forecasts for files that exist in THIS folder (the preview's project root), so the deep dive's
// "Today" side shows real code read from disk. Edits are hunks with REAL line numbers, like a real
// agent sends them. Files that don't exist here are simply skipped. At most 4 files.
function simulatedFileChanges(o) {
  const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8').replace(/\n$/, '').split('\n') : null);
  const lineOf = (lines, needle) => lines.findIndex((l) => l.includes(needle)) + 1; // 1-based, 0 if missing
  const tag = `// simulated by the preview for: ${o.name.slice(0, 50)}`;
  const out = [];

  const handoff = read('src/handoff.ts');
  if (handoff) {
    const hunks = [{ startLine: 2, endLine: 1, label: 'Import the session module', content: "import { session } from './session.js';" }];
    const fmt = lineOf(handoff, 'export function formatDuration');
    if (fmt) hunks.push({ startLine: fmt, endLine: fmt + 2, label: 'Durations also show hours', content: ['export function formatDuration(ms: number): string {', "  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)} hours`;", "  return ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : `${Math.round(ms / 60_000)} minutes`;", '}'].join('\n') });
    hunks.push({ startLine: handoff.length + 1, endLine: handoff.length, label: 'New helper at the end', content: ['', tag, 'export function sessionIsActive(): boolean {', '  return session.isActive();', '}'].join('\n') });
    out.push({ path: 'src/handoff.ts', status: 'edited', hunks, note: 'Simulated edit' });
  }
  const open = read('src/open.ts');
  const best = open ? lineOf(open, '// Best-effort') : 0;
  if (best) out.push({ path: 'src/browser/open.ts', from: 'src/open.ts', status: 'moved-edited', hunks: [{ startLine: best, endLine: best, label: 'Header comment', content: `${tag}\n${open[best - 1]}` }] });
  if (existsSync('scripts/smoke-http.mjs')) out.push({ path: 'scripts/smoke-http.mjs', status: 'removed', note: 'Simulated removal' });
  out.push({
    path: 'src/session.ts',
    status: 'new',
    content: [tag, '', 'let active = false;', '', 'export const session = {', '  start() {', '    active = true;', '  },', '  isActive() {', '    return active;', '  },', '};'].join('\n'),
  });
  return out.slice(0, 4);
}
