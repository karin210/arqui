// `reasonboard uninstall`: take reasonBoard out of the coding agents on this machine, after asking. The reverse of
// `setup`: its registration, and the rules that let the agents use its tools. Nothing else in their settings changes,
// and the decision records in your projects stay. What it knows about each agent is in allow.ts.
import { AGENT_IDS, AGENTS, mentionsReasonBoard, read, where, write, type Machine } from './allow.js';
import { terminal, type Ask } from './setup.js';

export interface UninstallOptions extends Machine {
  only?: string[]; // agent ids; without them, every agent that has something of reasonBoard's
}
export interface UninstallItem {
  id: string;
  name: string;
  server?: string; // where it is registered
  rule?: string; // the file with a rule of its own (in the other agents the rule goes with the registration)
  notes: string[]; // what is left for the developer to do
  errors: string[];
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What uninstall would remove. Writes nothing. Agents are found by their settings, even if they are no longer installed. */
export function planUninstall(o: UninstallOptions = {}): UninstallItem[] {
  const only = o.only ?? [];
  const w = where(o);
  return AGENTS.filter((a) => !only.length || only.includes(a.id)).map((a) => {
    const item: UninstallItem = { id: a.id, name: a.name, notes: [], errors: [] };
    // A file that can't be read as its agent would is never edited. Say so only if reasonBoard is in it.
    const attempt = (file: string, f: () => void) => {
      try {
        f();
      } catch (e) {
        if (mentionsReasonBoard(file)) item.errors.push(`${file}: ${message(e)}`);
      }
    };
    attempt(a.serverFile(w), () => {
      if (a.unregister.present(w)) item.server = a.serverFile(w);
      const note = a.unregister.note?.(w);
      if (note) item.notes.push(note);
    });
    const file = a.file(w);
    if (a.disallow) attempt(file, () => { if (a.disallow!(read(file)) !== read(file)) item.rule = file; });
    return item;
  });
}

/** Remove them. The rule and the registration are independent: one failing doesn't keep the other. */
export function uninstall(o: UninstallOptions = {}): UninstallItem[] {
  const w = where(o);
  return planUninstall(o).map((p) => {
    const a = AGENTS.find((x) => x.id === p.id)!;
    const done: UninstallItem = { ...p, server: undefined, rule: undefined, errors: [...p.errors] };
    if (p.rule)
      try {
        write(p.rule, a.disallow!(read(p.rule)));
        done.rule = p.rule;
      } catch (e) {
        done.errors.push(`${p.rule}: ${message(e)}`);
      }
    if (p.server)
      try {
        a.unregister.remove(w);
        done.server = p.server;
      } catch (e) {
        done.errors.push(message(e));
      }
    return done;
  });
}

const HELP = `Usage: reasonboard uninstall [agent...] [--yes] [--dry-run]

Takes reasonBoard out of the coding agents on this machine: its registration, and the rules that let them use its
tools without asking. It shows what it will remove and asks first. Everything else in their settings stays, and so
do the decision records in your projects.

  agent...     only these: ${AGENT_IDS.join(', ')}
  --yes        don't ask
  --dry-run    show what it would remove, and stop`;

/** The command line. Returns the exit code. `ask` stands in for the terminal in the tests. */
export async function uninstallCommand(args: string[], machine: Machine & { ask?: Ask } = {}): Promise<number> {
  const only = args.filter((a) => !a.startsWith('-'));
  const flags = args.filter((a) => a.startsWith('-'));
  const unknown = [...only.filter((a) => !AGENT_IDS.includes(a)), ...flags.filter((a) => !['--yes', '-y', '--dry-run', '--help', '-h'].includes(a))];
  if (unknown.length) {
    console.log(`Unknown: ${unknown.join(', ')}\n\n${HELP}`);
    return 1;
  }
  if (flags.includes('--help') || flags.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const { ask: givenAsk, ...rest } = machine;
  const o: UninstallOptions = { ...rest, only };
  const plan = planUninstall(o).filter((p) => p.server || p.rule || p.notes.length || p.errors.length);
  const changes = plan.some((p) => p.server || p.rule);
  const projects = "Registrations kept inside a project (a .mcp.json, say) aren't searched: remove those by hand.";
  if (!plan.length) {
    console.log(`reasonBoard isn't in the user settings of ${only.length ? 'these agents' : 'any agent it can set up'}. Nothing to remove.\n${projects}`);
    return 0;
  }

  console.log(changes ? 'This will be removed:\n' : 'Nothing here can be removed for you:\n');
  for (const p of plan) print(p, 'registration', 'rule allowing its tools');
  if (!changes) return plan.some((p) => p.errors.length) ? 1 : 0;
  console.log('Everything else in these files stays, and so do the decision records in your projects.');
  if (flags.includes('--dry-run')) return 0;

  if (!flags.includes('--yes') && !flags.includes('-y')) {
    const t = terminal(givenAsk);
    if (!t) {
      console.log('\nNothing was changed: there is no terminal to ask in. Run it again with --yes to go ahead.');
      return 1;
    }
    try {
      if (!(await t.ask('Remove reasonBoard from these agents?'))) {
        console.log('Nothing was changed.');
        return 0;
      }
    } finally {
      t.close();
    }
  }

  const results = uninstall(o).filter((p) => p.server || p.rule || p.notes.length || p.errors.length);
  console.log('');
  for (const r of results) print(r, 'registration removed', 'rule removed');
  console.log(`Sessions that are already open keep reasonBoard until you restart them.\n${projects}`);
  return results.some((r) => r.errors.length) ? 1 : 0;
}

function print(p: UninstallItem, server: string, rule: string): void {
  console.log(`  ${p.name}`);
  if (p.server) console.log(`    ${server}: ${p.server}`);
  if (p.rule) console.log(`    ${rule}: ${p.rule}`);
  for (const n of p.notes) console.log(`    you still need to: ${n}`);
  for (const e of p.errors) console.log(`    not changed: ${e}`);
  console.log('');
}
