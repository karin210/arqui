// Open the decision view for a fixture, without an agent. Prints the outcome when you click.
// Questions asked in the Discussion panel get canned answers from a simulated agent, so the
// whole loop can be tried (and the UI developed) without Claude.
// UI files are read per request: edit ui/* and just reload the page.
// Usage: npm run preview -- [payload.json] [--no-open]
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--no-open')) process.env.ARQUI_NO_OPEN = '1';
process.env.ARQUI_UI_LIVE = '1'; // re-read ui/* per request: edit the UI and just reload (set before importing http.js)
const file = args.find((a) => !a.startsWith('--')) ?? new URL('../examples/zustand-to-jotai.json', import.meta.url);

const { DecisionRequest } = await import('../dist/schema.js');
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
  const r = await continueDecision({ decisionId: decision.id, answers, revise }, { signal: ac.signal });
  if (!r.ok) {
    console.error('continue failed:', r.error);
    process.exit(1);
  }
  outcome = r.outcome;
}
console.log('Outcome:', JSON.stringify(outcome, null, 2));
process.exit(0);
