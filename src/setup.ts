// `reasonboard setup`: register reasonBoard in the coding agents on this machine, after asking. Letting them use its tools
// without asking each time is a question of its own, and optional. What it knows about each agent is in allow.ts.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { AGENT_IDS, AGENTS, allow, TOOLS, where, type AllowResult, type Launch, type Machine } from './allow.js';

/** How the agents should start this copy of reasonBoard: through npx when that is how it is running now. */
export function launchCommand(entry = fileURLToPath(new URL('./index.js', import.meta.url)), platform = process.platform): Launch {
  if (!/[\\/]_npx[\\/]/.test(entry)) return { command: 'node', args: [entry] };
  // npx's folder is a cache: register the package, not the path. On Windows npx is a batch file.
  const name = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name as string;
  return platform === 'win32' ? { command: 'cmd', args: ['/c', 'npx', '-y', name] } : { command: 'npx', args: ['-y', name] };
}

export interface SetupOptions extends Machine {
  only?: string[]; // agent ids; without them, every agent installed here
  launch?: Launch;
  allowTools?: boolean; // also add the rule that allows its tools (default false: only register)
  cursorList?: boolean; // start Cursor's allowlist file, which replaces the list in its settings
}
export interface PlanItem {
  id: string;
  name: string;
  register: boolean;
  allow: AllowResult['status'] | 'skipped';
  file: string; // where the rule goes
  rule: string; // what it says
  detail?: string;
}
export interface SetupResult extends PlanItem {
  error?: string;
}

/** What setup would do. Writes nothing. */
export function planSetup(o: SetupOptions = {}): PlanItem[] {
  const only = o.only ?? [];
  const w = where(o);
  return AGENTS.filter((a) => (only.length ? only.includes(a.id) : a.installed(w))).map((a) => {
    const register = !a.registered(w);
    const base = { id: a.id, name: a.name, register, file: a.file(w), rule: a.rule };
    const r = allowOne(a.id, o, true);
    if (!o.allowTools) return { ...base, allow: r.status === 'already' ? ('already' as const) : ('skipped' as const) };
    // These keep the rule in the server's own entry, which setup is about to add.
    const inEntry = register && ['codex', 'gemini', 'cline'].includes(a.id) && r.status === 'manual';
    return { ...base, allow: inEntry ? ('added' as const) : r.status, detail: inEntry ? undefined : r.detail };
  });
}

const allowOne = (id: string, o: SetupOptions, dryRun: boolean): AllowResult =>
  allow({ home: o.home, env: o.env, platform: o.platform, run: o.run, dryRun, only: [id], startCursorList: !!o.cursorList })[0]!;

export function setup(o: SetupOptions = {}): SetupResult[] {
  const launch = o.launch ?? launchCommand();
  return planSetup(o).map((p) => {
    try {
      if (p.register) AGENTS.find((a) => a.id === p.id)!.register(where(o), launch);
    } catch (e) {
      // Not registered: a rule for it would be left over from nothing.
      return { ...p, register: false, allow: 'skipped' as const, detail: undefined, error: e instanceof Error ? e.message : String(e) };
    }
    if (!o.allowTools) return p;
    const r = allowOne(p.id, o, false);
    return { ...p, allow: r.status, detail: r.status === 'error' ? undefined : r.detail, error: r.status === 'error' ? r.detail : undefined };
  });
}

const HELP = `Usage: reasonboard setup [agent...] [--yes] [--allow | --no-allow] [--dry-run]

Registers reasonBoard in the coding agents on this machine, for all your projects. It shows what it will change and
asks first. Then it offers, as a separate and optional question, to let them use reasonBoard's tools without asking
each time.

  agent...     only these: ${AGENT_IDS.join(', ')}
  --yes        don't ask: only register, unless you add --allow
  --allow      allow reasonBoard's tools too, without the second question
  --no-allow   don't allow them, and skip the second question
  --dry-run    show what it would change, and stop

To undo it: reasonboard uninstall`;

export type Ask = (question: string) => Promise<boolean>;
/** Yes/no questions in the terminal (no by default), or `given` in the tests. Nothing when there is no terminal to ask in. */
export function terminal(given?: Ask): { ask: Ask; close: () => void } | undefined {
  if (given) return { ask: given, close: () => {} };
  if (!process.stdin.isTTY) return undefined;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return { ask: async (q) => /^y(es)?$/i.test((await rl.question(`\n${q} [y/N] `)).trim()), close: () => rl.close() };
}
/** `ask` stands in for the terminal in the tests. */
export type SetupMachine = Machine & { ask?: Ask; launch?: Launch };

const COST = `Without this, an agent may ask you before each reasonBoard call: several times in one decision, in its own window
while you are in the browser. You can change your mind with "reasonboard allow".`;

/** The command line. Returns the exit code. */
export async function setupCommand(args: string[], machine: SetupMachine = {}): Promise<number> {
  const only = args.filter((a) => !a.startsWith('-'));
  const flags = args.filter((a) => a.startsWith('-'));
  const unknown = [...only.filter((a) => !AGENT_IDS.includes(a)), ...flags.filter((a) => !['--yes', '-y', '--dry-run', '--allow', '--no-allow', '--help', '-h'].includes(a))];
  if (unknown.length) {
    console.log(`Unknown: ${unknown.join(', ')}\n\n${HELP}`);
    return 1;
  }
  if (flags.includes('--help') || flags.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  if (flags.includes('--allow') && flags.includes('--no-allow')) {
    console.log('Use --allow or --no-allow, not both. Nothing was changed.');
    return 1;
  }
  const yes = flags.includes('--yes') || flags.includes('-y');
  const dryRun = flags.includes('--dry-run');
  const { ask: givenAsk, ...rest } = machine;
  const o: SetupOptions = { ...rest, only, allowTools: false };
  const plan = planSetup({ ...o, allowTools: true });
  if (!plan.length) {
    console.log(`None of the agents reasonBoard can set up was found here (${AGENT_IDS.join(', ')}).\nTo register it by hand, see https://github.com/karin210/reasonboard/blob/main/docs/configuration.md`);
    return 1;
  }

  const width = Math.max(...plan.map((p) => p.name.length)) + 2;
  const register = plan.some((p) => p.register);
  // Offered unless the flags settle it. --yes alone doesn't count as a yes to this.
  const offer = !flags.includes('--no-allow') && (!yes || flags.includes('--allow'));
  const rules = plan.filter((p) => p.allow === 'added');
  const cursor = plan.some((p) => p.id === 'cursor' && p.allow === 'manual');
  const pending = plan.filter((p) => p.allow === 'manual' || p.allow === 'error');

  console.log('reasonBoard can be registered in these agents:\n');
  for (const p of plan) console.log(`  ${p.name.padEnd(width)}${p.register ? 'register reasonBoard' : 'already registered'}`);

  const showRules = () => {
    console.log(`\nOptional: let them use reasonBoard's ${TOOLS.length} tools without asking each time. It covers only reasonBoard's tools:\neverything else your agents do is asked as before. This is what would be added:\n`);
    for (const p of rules) console.log(`  ${p.name.padEnd(width)}${p.rule}\n  ${''.padEnd(width)}${p.file}`);
  };
  const showPending = () => {
    if (!offer || !pending.length) return;
    console.log(`\nAllowing reasonBoard's tools takes a step of yours here:\n`);
    for (const p of pending) console.log(`  ${p.name.padEnd(width)}${p.detail}`);
  };
  const failed = plan.some((p) => p.allow === 'error');
  if (!register && !(offer && (rules.length || cursor))) {
    console.log('\nNothing to change.');
    if (rules.length || cursor) console.log(`Your agents may ask before they use reasonBoard's tools. To allow them: reasonboard allow`);
    showPending();
    return offer && failed ? 1 : 0;
  }
  if (dryRun) {
    if (offer && rules.length) showRules();
    showPending();
    return 0;
  }

  if (yes) o.allowTools = flags.includes('--allow');
  else {
    const t = terminal(givenAsk);
    if (!t) {
      console.log('\nNothing was changed: there is no terminal to ask in. Run it again with --yes to register it, and --allow to allow its tools too.');
      return 1;
    }
    try {
      if (register && !(await t.ask('Register reasonBoard in these agents?'))) {
        console.log('Nothing was changed.');
        return 0;
      }
      if (offer && rules.length) {
        showRules();
        if (!flags.includes('--allow')) console.log(`\n${COST}`);
        o.allowTools = flags.includes('--allow') || (await t.ask("Allow reasonBoard's tools?"));
      } else o.allowTools = offer;
      if (o.allowTools && cursor) o.cursorList = await t.ask("Cursor: allow reasonBoard's tools through ~/.cursor/permissions.json? Its list replaces the MCP allowlist in Cursor's settings, if you have one there.");
    } finally {
      t.close();
    }
  }

  const results = setup(o);
  console.log('');
  for (const r of results) console.log(`  ${r.name.padEnd(width)}${r.error ? `failed: ${r.error}` : describeDone(r)}`);
  if (results.some((r) => r.allow === 'skipped' && !r.error)) console.log(`\nTo let them use reasonBoard's tools without asking: reasonboard allow`);
  console.log('\nStart a new session in each agent, then ask it something like "should we use X or Y here?".\nTo undo this: reasonboard uninstall');
  return results.some((r) => r.error) ? 1 : 0;
}

const describeDone = (r: SetupResult) =>
  [r.register ? 'registered' : 'already registered', r.allow === 'manual' ? `you still need to: ${r.detail}` : r.allow === 'skipped' ? 'may ask before each tool' : 'tools allowed'].join(', ');
