// `reasonboard setup`: register reasonBoard in the coding agents on this machine and let them use its tools without
// asking each time, after one question. What it knows about each agent is in allow.ts.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { AGENT_IDS, AGENTS, allow, where, type AllowResult, type Launch, type Machine } from './allow.js';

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
  allowTools?: boolean; // default true
  cursorList?: boolean; // start Cursor's allowlist file, which replaces the list in its settings
}
export interface PlanItem {
  id: string;
  name: string;
  register: boolean;
  allow: AllowResult['status'] | 'skipped';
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
    if (o.allowTools === false) return { id: a.id, name: a.name, register, allow: 'skipped' as const };
    const r = allowOne(a.id, o, true);
    // These keep the rule in the server's own entry, which setup is about to add.
    const inEntry = register && ['codex', 'gemini', 'cline'].includes(a.id) && r.status === 'manual';
    return { id: a.id, name: a.name, register, allow: inEntry ? ('added' as const) : r.status, detail: inEntry ? undefined : r.detail };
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
    if (o.allowTools === false) return p;
    const r = allowOne(p.id, o, false);
    return { ...p, allow: r.status, detail: r.status === 'error' ? undefined : r.detail, error: r.status === 'error' ? r.detail : undefined };
  });
}

const HELP = `Usage: reasonboard setup [agent...] [--yes] [--dry-run] [--no-allow]

Registers reasonBoard in the coding agents on this machine, for all your projects, and lets them use its tools
without asking each time. It shows what it will change and asks first.

  agent...     only these: ${AGENT_IDS.join(', ')}
  --yes        don't ask
  --dry-run    show what it would change, and stop
  --no-allow   only register: the agents keep asking before they use reasonBoard's tools`;

type Ask = (question: string) => Promise<boolean>;
/** `ask` stands in for the terminal in the tests. */
export type SetupMachine = Machine & { ask?: Ask; launch?: Launch };

/** The command line. Returns the exit code. */
export async function setupCommand(args: string[], machine: SetupMachine = {}): Promise<number> {
  const only = args.filter((a) => !a.startsWith('-'));
  const flags = args.filter((a) => a.startsWith('-'));
  const unknown = [...only.filter((a) => !AGENT_IDS.includes(a)), ...flags.filter((a) => !['--yes', '-y', '--dry-run', '--no-allow', '--help', '-h'].includes(a))];
  if (unknown.length) {
    console.log(`Unknown: ${unknown.join(', ')}\n\n${HELP}`);
    return 1;
  }
  if (flags.includes('--help') || flags.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const { ask: givenAsk, ...rest } = machine;
  const o: SetupOptions = { ...rest, only, allowTools: !flags.includes('--no-allow') };
  const plan = planSetup(o);
  if (!plan.length) {
    console.log(`None of the agents reasonBoard can set up was found here (${AGENT_IDS.join(', ')}).\nTo register it by hand, see https://github.com/karin210/reasonboard/blob/main/docs/configuration.md`);
    return 1;
  }

  console.log('reasonBoard can be set up in these agents:\n');
  const width = Math.max(...plan.map((p) => p.name.length)) + 2;
  for (const p of plan) console.log(`  ${p.name.padEnd(width)}${describePlan(p)}`);
  const changes = plan.some((p) => p.register || p.allow === 'added');
  const askCursor = plan.some((p) => p.id === 'cursor' && p.allow === 'manual');
  if (!changes && !askCursor) {
    console.log('\nNothing to change.');
    return plan.some((p) => p.allow === 'error') ? 1 : 0;
  }
  if (plan.some((p) => p.allow === 'added'))
    console.log('\nWith its tools allowed, an agent opens and updates the decision view without asking you each time.\nThe rule covers only reasonBoard: everything else your agents do is asked as before.');
  if (flags.includes('--dry-run')) return 0;

  if (!flags.includes('--yes') && !flags.includes('-y')) {
    if (!givenAsk && !process.stdin.isTTY) {
      console.log('\nNothing was changed: there is no terminal to ask in. Run it again with --yes to go ahead.');
      return 1;
    }
    const rl = givenAsk ? undefined : createInterface({ input: process.stdin, output: process.stdout });
    const ask: Ask = givenAsk ?? (async (q) => /^y(es)?$/i.test((await rl!.question(`\n${q} [y/N] `)).trim()));
    try {
      if (changes && !(await ask('Go ahead?'))) {
        console.log('Nothing was changed.');
        return 0;
      }
      if (askCursor) o.cursorList = await ask('Cursor: allow reasonBoard through ~/.cursor/permissions.json? Its list replaces the MCP allowlist in Cursor\'s settings, if you have one there.');
    } finally {
      rl?.close();
    }
  }

  const results = setup(o);
  console.log('');
  for (const r of results) console.log(`  ${r.name.padEnd(width)}${r.error ? `failed: ${r.error}` : describeDone(r)}`);
  console.log('\nStart a new session in each agent, then ask it something like "should we use X or Y here?".');
  return results.some((r) => r.error) ? 1 : 0;
}

const describePlan = (p: PlanItem) =>
  [
    p.register ? 'register reasonBoard' : 'already registered',
    p.allow === 'added' ? 'allow its tools' : p.allow === 'already' ? 'its tools are allowed' : p.allow === 'manual' ? `tools: ${p.detail}` : p.allow === 'error' ? `tools: can't, ${p.detail}` : 'keeps asking',
  ].join(', ');
const describeDone = (r: SetupResult) =>
  [r.register ? 'registered' : 'already registered', r.allow === 'manual' ? `you still need to: ${r.detail}` : r.allow === 'skipped' ? 'asks before each tool' : 'tools allowed'].join(', ');
