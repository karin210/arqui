// Open the decision view for a fixture, without an agent. Prints the outcome when you click.
// Questions asked in the Discussion panel get canned answers from a simulated agent, so the
// whole loop can be tried (and the UI developed) without Claude.
// UI files are read per request: edit ui/* and just reload the page.
// Usage: npm run preview -- [payload.json] [--no-open]
import { existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--no-open')) process.env.ARQUI_NO_OPEN = '1';
process.env.ARQUI_UI_LIVE = '1'; // re-read ui/* per request: edit the UI and just reload (set before importing http.js)
const file = args.find((a) => !a.startsWith('--')) ?? new URL('../examples/zustand-to-jotai.json', import.meta.url);

const { DecisionRequest, DeepDive } = await import('../dist/schema.js');
const { runDecision, continueDecision } = await import('../dist/handoff.js');

// Parse exactly like the MCP SDK does, so defaults (e.g. node.change) are applied.
const parsed = DecisionRequest.safeParse(JSON.parse(readFileSync(file, 'utf8')));
if (!parsed.success) {
  console.error('Invalid payload:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}

const ac = new AbortController();
process.on('SIGINT', () => ac.abort());
// The HTTP server and heartbeat are unref'd (an MCP server lives as long as its stdin) and there is
// no timeout by default, so this standalone script must keep the event loop alive itself.
setInterval(() => {}, 1 << 30);

let { outcome, decision } = await runDecision(parsed.data, {
  signal: ac.signal,
  onReady: ({ url }) => console.log(`\nDecision view: ${url}\n(Ctrl+C to abort)\n`),
});

// Simulated agent: answer every question after a short "research" delay.
while (outcome.status === 'question') {
  for (const q of outcome.questions) console.log(`[question ${q.threadId}] ${q.topic}: ${q.text}`);
  for (const x of outcome.dives) console.log(`[deep dive] ${x.name}`);
  await new Promise((r) => setTimeout(r, 2500));
  const answers = outcome.questions.map((q) => ({
    threadId: q.threadId,
    // a real agent names auto-named topics properly; the simulation just shows the rename happening
    topic: q.autoTopic ? `${q.text.split(/\s+/).slice(0, 4).join(' ')} (agent title)`.slice(0, 60) : undefined,
    answer:
      `*(simulated agent, preview mode)*\n\nYou asked about **${q.topic}**:\n\n> ${q.text.split('\n')[0]}\n\n` +
      'A real agent would read the relevant files and answer here, e.g.:\n\n' +
      '- `src/stores/cart.ts` uses `persist`; in jotai that becomes `atomWithStorage`\n' +
      '- about **3 files** change\n\n```ts\nconst cartAtom = atomWithStorage("cart", []);\n```',
  }));
  // Demo of revisions: asking about an "alternative" makes the simulated agent add an option.
  let revise;
  const wantsAlternative = outcome.questions.some((q) => /alternative/i.test(q.text));
  if (wantsAlternative && !decision.request.options.some((o) => o.id === 'simulated-alternative')) {
    const base = decision.request.options[0];
    revise = {
      updateOptions: [],
      addOptions: [{ ...base, id: 'simulated-alternative', name: 'Alternative from the discussion (simulated)', summary: 'Added by the simulated agent because you asked about alternatives.' }],
    };
  }
  const deepDives = outcome.dives.map((x) => simulatedDeepDive(decision, x.optionId));
  const r = await continueDecision({ decisionId: decision.id, answers, revise, deepDives }, { signal: ac.signal });
  if (!r.ok) {
    console.error('continue failed:', r.error);
    process.exit(1);
  }
  outcome = r.outcome;
}
console.log('Outcome:', JSON.stringify(outcome, null, 2));
process.exit(0);

// A complete, made-up deep dive built from the option itself, so every section of the page shows.
// A real agent reads the codebase and sends specific content instead.
function simulatedDeepDive(decision, optionId) {
  const o = decision.request.options.find((x) => x.id === optionId);
  const chips = o.pros.map((p) => p.split(/[,.;:(]/)[0].trim().split(/\s+/).slice(0, 5).join(' ')).slice(0, 5);
  const graph = o.topology ?? {
    nodes: [{ id: 'ui', label: 'UI', kind: 'component' }, { id: 'core', label: o.name.slice(0, 40), kind: 'module', change: 'added' }],
    edges: [{ from: 'ui', to: 'core', label: 'uses', change: 'added' }],
  };
  // Rough guess for the simulation only: a real agent knows whether users would see a difference.
  const uiChanges = /sign|login|session|cookie|screen|page|form/i.test(`${o.name} ${o.summary}`);
  const raw = {
    optionId,
    uiChanges,
    benefits: chips.length ? chips : ['Simpler code'],
    impact: [
      { dimension: 'Scalability', score: 1, note: 'Simulated: more room to grow' },
      { dimension: 'Security', score: o.risk === 'high' ? -1 : 1, note: 'Simulated: depends on the risk level' },
      { dimension: 'Performance', score: 2, note: 'Simulated: fewer round-trips' },
      { dimension: 'Maintainability', score: -1, note: 'Simulated: more moving parts to keep in sync' },
      { dimension: 'Debugging', score: -1, note: 'Simulated: one more layer to trace' },
      { dimension: 'UX/UI', score: 0, note: 'Simulated: no visible change' },
      { dimension: 'Team effort', score: o.effort === 'high' ? -2 : o.effort === 'medium' ? -1 : 0, note: `Effort is ${o.effort}` },
    ],
    dataFlow: { caption: 'Simulated: the option topology, as a data flow', graph },
    mentalModel: {
      caption: 'Simulated: what a developer keeps in mind',
      graph: {
        nodes: [
          { id: 'state', label: 'State', kind: 'store' },
          { id: 'logic', label: 'Business rules', kind: 'module', change: 'modified' },
          { id: 'view', label: 'Views', kind: 'component' },
          { id: 'new', label: 'New concept', kind: 'module', change: 'added' },
        ],
        edges: [
          { from: 'view', to: 'logic', label: 'calls' },
          { from: 'logic', to: 'state', label: 'reads/writes' },
          { from: 'logic', to: 'new', label: 'delegates', change: 'added' },
        ],
      },
    },
    wireframes: !uiChanges ? [] : [
      {
        screen: 'Sign in',
        note: 'Simulated example',
        before: { blocks: [{ kind: 'header', label: 'Sign in' }, { kind: 'input', label: 'Email' }, { kind: 'input', label: 'Password' }, { kind: 'button', label: 'Sign in' }] },
        after: {
          blocks: [
            { kind: 'header', label: 'Sign in' },
            { kind: 'input', label: 'Email' },
            { kind: 'input', label: 'Password', change: 'modified' },
            { kind: 'text', label: 'Stay signed in on this device', change: 'added' },
            { kind: 'button', label: 'Sign in' },
            { kind: 'toast', label: 'Session renewed', change: 'added' },
          ],
        },
      },
      {
        screen: 'Profile',
        after: { blocks: [{ kind: 'header', label: 'Profile' }, { kind: 'image', label: 'Avatar' }, { kind: 'card', label: 'Live role badge', change: 'removed' }, { kind: 'list', label: 'Bookings' }] },
      },
    ],
    fileChanges: simulatedFileChanges(o),
    journeys: [
      {
        feature: 'Login flow',
        summary: 'Simulated: one step fewer for returning users',
        steps: [
          { label: 'Open app', actor: 'user' },
          { label: 'Enter credentials', actor: 'user' },
          { label: 'Verify token', actor: 'system', change: 'modified', note: 'Checked locally' },
          { label: 'Refresh session silently', actor: 'system', change: 'added' },
          { label: 'Re-enter password', actor: 'user', change: 'removed' },
          { label: 'See dashboard', actor: 'user' },
        ],
      },
      {
        feature: 'Booking flow',
        steps: [
          { label: 'Pick a service', actor: 'user' },
          { label: 'Choose a slot', actor: 'user' },
          { label: 'Check availability', actor: 'system', change: 'modified' },
          { label: 'Confirm booking', actor: 'user' },
        ],
      },
    ],
    roadmap: [
      { phase: 'Spike', weeks: 0.5 },
      { phase: 'Core change', weeks: o.effort === 'high' ? 4 : 1.5 },
      { phase: 'Migrate callers', weeks: o.effort === 'high' ? 3 : 1 },
      { phase: 'Hardening', weeks: 1 },
    ],
    risks: o.cons.slice(0, 4).map((c, i) => ({
      risk: c.slice(0, 80),
      likelihood: ['high', 'medium', 'low', 'medium'][i],
      impact: ['medium', 'high', 'low', 'low'][i],
      mitigation: 'Simulated mitigation',
    })),
    codeImpact: [
      { area: 'app/stores', size: 'large', files: 6 },
      { area: 'app/middleware', size: 'medium', files: 2 },
      { area: 'api/dependencies', size: 'small', files: 1 },
    ],
  };
  return DeepDive.parse(raw); // same validation as the MCP tool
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
