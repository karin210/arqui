// Smoke test for `reasonboard setup`, `reasonboard allow` and `reasonboard uninstall` (run after `npm run build`). Works on a throwaway home folder: your own
// settings are never read or written.
// Usage: node scripts/smoke-setup.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'jsonc-parser';
import { allow, remove } from '../dist/allow.js';
import { planUninstall, uninstall, uninstallCommand } from '../dist/uninstall.js';
import { launchCommand, planSetup, setup, setupCommand } from '../dist/setup.js';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
  if (!ok) failed++;
};
const root = mkdtempSync(join(tmpdir(), 'reasonboard-allow-'));
let n = 0;
function home(files) {
  const dir = join(root, String(++n));
  mkdirSync(dir);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  const run = (o = {}) => Object.fromEntries(allow({ home: dir, env: {}, platform: 'linux', ...o }).map((r) => [r.id, r]));
  return { dir, run, text: (f) => readFileSync(join(dir, f), 'utf8'), json: (f) => parse(readFileSync(join(dir, f), 'utf8'), [], { allowTrailingComma: true }), has: (f) => existsSync(join(dir, f)) };
}
const REG = JSON.stringify({ mcpServers: { reasonboard: { command: 'node' } } });
const AG = '.gemini/antigravity-cli/settings.json';

{
  const h = home({});
  const r = h.run();
  check('nothing registered -> nothing written', Object.values(r).every((x) => x.status === 'not-registered') && !h.has('.claude') && !h.has('.gemini'));
}
{
  const h = home({ '.gemini/config/mcp_config.json': REG, [AG]: '{\n  // mine\n  "model": "x",\n  "permissions": { "allow": ["command(git)"], "deny": ["command(sudo)"] }\n}\n' });
  check('dry run says added', h.run({ dryRun: true }).antigravity.status === 'added');
  check('...and writes nothing', !h.text(AG).includes('reasonboard'));
  check('antigravity added', h.run().antigravity.status === 'added');
  const j = h.json(AG);
  check('existing rules, settings and comments kept', j.permissions.allow.join() === 'command(git),mcp(reasonboard/*)' && j.permissions.deny.length === 1 && j.model === 'x' && h.text(AG).includes('// mine'), h.text(AG));
  const once = h.text(AG);
  check('running again changes nothing', h.run().antigravity.status === 'already' && h.text(AG) === once);
}
{
  const h = home({ '.claude.json': JSON.stringify({ projects: { '/p': { mcpServers: { reasonboard: {} } } } }) });
  check('claude: a project registration counts, and the file is created', h.run().claude.status === 'added' && h.json('.claude/settings.json').permissions.allow[0] === 'mcp__reasonboard__*');
}
{
  const T = 'model = "m"\r\n\r\n[mcp_servers.reasonboard]\r\ncommand = "node"\r\n\r\n[mcp_servers.reasonboard.env]\r\nA = "1"\r\n\r\n[tui]\r\nx = true\r\n';
  const h = home({ '.codex/config.toml': T });
  h.run();
  check('codex: one line in its own table, CRLF kept', h.text('.codex/config.toml') === T.replace('[mcp_servers.reasonboard]\r\n', '[mcp_servers.reasonboard]\r\ndefault_tools_approval_mode = "approve"\r\n'), h.text('.codex/config.toml'));
  check('codex: again -> already', h.run().codex.status === 'already');
  const other = '[mcp_servers.other]\ndefault_tools_approval_mode = "prompt"\n\n[mcp_servers."reasonboard"]\ndefault_tools_approval_mode = "prompt" # hm\n';
  const h2 = home({ '.codex/config.toml': other });
  h2.run();
  check("codex: replaces reasonBoard's mode only", h2.text('.codex/config.toml') === other.replace('"prompt" # hm', '"approve" # hm'), h2.text('.codex/config.toml'));
}
{
  const h = home({ '.cursor/mcp.json': REG });
  check('cursor: no list in the file -> asks you, writes nothing', h.run().cursor.status === 'manual' && !h.has('.cursor/permissions.json'));
  check('cursor: named -> starts the list', h.run({ only: ['cursor'] }).cursor.status === 'added' && h.json('.cursor/permissions.json').mcpAllowlist[0] === 'reasonboard:*');
  const h2 = home({ '.cursor/mcp.json': REG, '.cursor/permissions.json': '{ "mcpAllowlist": ["github:*"] }' });
  h2.run();
  check('cursor: an existing list is added to', h2.json('.cursor/permissions.json').mcpAllowlist.join() === 'github:*,reasonboard:*');
}
{
  const h = home({ '.gemini/settings.json': REG, '.cline/data/settings/cline_mcp_settings.json': REG, '.config/zed/settings.json': '// Zed\n{\n  "context_servers": { "reasonboard": {} },\n  "agent": { "tool_permissions": { "default": "confirm" } },\n}\n' });
  const r = h.run();
  check('gemini: trust on its server entry', r.gemini.status === 'added' && h.json('.gemini/settings.json').mcpServers.reasonboard.trust === true);
  check('cline: the five tools auto-approved', h.json('.cline/data/settings/cline_mcp_settings.json').mcpServers.reasonboard.autoApprove.length === 5);
  const z = h.json('.config/zed/settings.json');
  check('zed: per-tool allow, the global default untouched', Object.keys(z.agent.tool_permissions.tools).length === 5 && z.agent.tool_permissions.tools['mcp:reasonboard:wait_decision'].default === 'allow' && z.agent.tool_permissions.default === 'confirm', h.text('.config/zed/settings.json'));
  check('zed: comment and trailing comma survive', h.text('.config/zed/settings.json').startsWith('// Zed'));
}
{
  const broken = '{ "permissions": { "allow": [ }';
  const h = home({ '.gemini/config/mcp_config.json': REG, [AG]: broken, '.claude.json': REG, '.claude/settings.json': '{ "permissions": { "allow": "all" } }' });
  const r = h.run();
  check('a file that does not parse is left alone', r.antigravity.status === 'error' && h.text(AG) === broken);
  check('an "allow" that is not a list is left alone', r.claude.status === 'error' && h.json('.claude/settings.json').permissions.allow === 'all');
}
{
  const h = home({});
  const env = { ...process.env, HOME: h.dir, USERPROFILE: h.dir, APPDATA: h.dir, PATH: h.dir, Path: h.dir, CODEX_HOME: '', CLAUDE_CONFIG_DIR: '', XDG_CONFIG_HOME: '', CLINE_MCP_SETTINGS_PATH: '' };
  const cliRaw = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url)), ...a], { encoding: 'utf8', timeout: 10_000, env });
  const cli = (...a) => cliRaw('allow', ...a);
  check('setup finds no agent on an empty machine -> exit 1', cliRaw('setup', '--yes').status === 1);
  mkdirSync(join(h.dir, '.codex'));
  writeFileSync(join(h.dir, '.codex/config.toml'), 'model = "m"\n');
  const noTty = cliRaw('setup');
  check('setup without a terminal or --yes changes nothing', noTty.status === 1 && noTty.stdout.includes('--yes') && h.text('.codex/config.toml') === 'model = "m"\n', noTty.stdout + noTty.stderr);
  const yes = cliRaw('setup', '--yes', '--allow');
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  check('setup --yes --allow end to end: registers this copy of reasonBoard and allows it', yes.status === 0 && h.text('.codex/config.toml') === `model = "m"\n\n[mcp_servers.reasonboard]\ndefault_tools_approval_mode = "approve"\ncommand = "node"\nargs = [${JSON.stringify(entry)}]\n`, h.text('.codex/config.toml') + yes.stdout + yes.stderr);
  check('setup again: nothing to change', cliRaw('setup', '--yes').stdout.includes('Nothing to change'));
  const un = cliRaw('uninstall');
  check('uninstall without a terminal or --yes changes nothing', un.status === 1 && un.stdout.includes('--yes') && h.text('.codex/config.toml').includes('reasonboard'));
  const gone = cliRaw('uninstall', '--yes');
  check('uninstall --yes end to end: the file is as it was before setup', gone.status === 0 && h.text('.codex/config.toml') === 'model = "m"\n', h.text('.codex/config.toml') + gone.stdout + gone.stderr);
  const help = cli('--help');
  check('reasonboard allow --help', help.status === 0 && help.stdout.includes('antigravity'));
  const bad = cli('nope');
  check('unknown agent -> exit 1', bad.status === 1 && bad.stdout.includes('Unknown: nope'));
}

// ---------- setup ----------
const launch = { command: 'node', args: ['/x y/index.js'] };
const quiet = async (f) => {
  const log = console.log;
  let out = '';
  console.log = (t = '') => (out += `${t}\n`);
  try {
    return { code: await f(), out };
  } finally {
    console.log = log;
  }
};
{
  const h = home({ [AG]: '{}', '.codex/config.toml': '', '.cursor/x': '', '.config/zed/settings.json': '// mine\n{ "theme": "One" }\n', '.config/opencode/opencode.jsonc': '{ "theme": "x" }' });
  const o = { home: h.dir, env: {}, platform: 'linux', launch, run: () => ({ ok: true, out: '1.19.6' }) };
  check('setup finds the agents installed here', planSetup(o).map((p) => p.id).join() === 'antigravity,codex,cursor,zed,opencode', planSetup(o).map((p) => p.id).join());
  check('...and the plan writes nothing', !h.has('.gemini/config') && h.text('.codex/config.toml') === '' && !h.has('.cursor/mcp.json'));

  const no = await quiet(() => setupCommand([], { ...o, ask: async () => false }));
  check('answering no changes nothing', no.code === 0 && no.out.includes('Nothing was changed') && !h.has('.gemini/config') && !h.has('.cursor/mcp.json'));

  const one = setup({ ...o, only: ['cursor'], allowTools: true });
  check('only cursor: the other agents are not touched', one.length === 1 && h.json(AG).permissions === undefined && h.text('.codex/config.toml') === '');
  check('cursor: registered, its allowlist file not started unasked', h.json('.cursor/mcp.json').mcpServers.reasonboard.command === 'node' && !h.has('.cursor/permissions.json') && one[0].allow === 'manual');

  const asked = [];
  const yes = await quiet(() => setupCommand([], { ...o, ask: async (q) => (asked.push(q), true) }));
  check('two questions, plus one for the cursor list', yes.code === 0 && asked.length === 3 && asked[2].includes('Cursor'), yes.out);
  check('antigravity: registered (eager) and allowed', h.json('.gemini/config/mcp_config.json').mcpServers.reasonboard.tools.request_decision.eager === true && h.json(AG).permissions.allow[0] === 'mcp(reasonboard/*)');
  check('codex: a new table with the rule', h.text('.codex/config.toml') === '[mcp_servers.reasonboard]\ndefault_tools_approval_mode = "approve"\ncommand = "node"\nargs = ["/x y/index.js"]\n', h.text('.codex/config.toml'));
  check('cursor: the list, once asked', h.json('.cursor/permissions.json').mcpAllowlist[0] === 'reasonboard:*');
  check('zed: registered, comment kept', h.json('.config/zed/settings.json').context_servers.reasonboard.args[0] === '/x y/index.js' && h.text('.config/zed/settings.json').startsWith('// mine'));
  check('opencode 1: under "mcp"', h.json('.config/opencode/opencode.jsonc').mcp.reasonboard.command.join() === 'node,/x y/index.js');
  const again = await quiet(() => setupCommand([], { ...o, ask: async () => { throw new Error('asked'); } }));
  check('a second run has nothing to change', again.code === 0 && again.out.includes('Nothing to change'), again.out);
}
{
  const h = home({ '.config/opencode/opencode.json': '{}', [AG]: '{}', '.gemini/config/mcp_config.json': '{ "mcpServers": { "reasonboard": { "command": "mine" } } }' });
  const o = { home: h.dir, env: {}, platform: 'linux', launch };
  setup({ ...o, run: () => ({ ok: true, out: '2.1.0' }) });
  check('opencode 2: under "mcp.servers"', h.json('.config/opencode/opencode.json').mcp.servers.reasonboard.type === 'local');
  check('an existing registration is kept as it is', h.json('.gemini/config/mcp_config.json').mcpServers.reasonboard.command === 'mine');
}
{
  const h = home({ [AG]: '{}' });
  setup({ home: h.dir, env: {}, platform: 'linux', launch });
  check('setup only registers unless told to allow the tools', h.json('.gemini/config/mcp_config.json').mcpServers.reasonboard && h.text(AG) === '{}');
}
{
  // Claude Code registers through its own command
  const h = home({ 'bin/claude': '' });
  const o = { home: h.dir, env: { PATH: join(h.dir, 'bin') }, platform: 'linux', launch };
  const calls = [];
  const fail = setup({ ...o, allowTools: true, run: () => ({ ok: false, out: 'boom' }) });
  check('claude: a failed registration is reported and adds no rule', fail[0].error.includes('boom') && !h.has('.claude/settings.json'));
  const ok = setup({ ...o, allowTools: true, run: (bin, args) => (calls.push([bin, ...args]), { ok: true, out: '' }) });
  check('claude: "claude mcp add" for the user, then the rule', calls[0].join(' ') === 'claude mcp add --scope user reasonboard -- node /x y/index.js' && ok[0].allow === 'added' && h.json('.claude/settings.json').permissions.allow[0] === 'mcp__reasonboard__*');
}
{
  const h = home({ '.codex/config.toml': '' });
  setup({ home: h.dir, env: {}, platform: 'linux', launch: { command: 'npx', args: ['-y', 'reasonboard'] }, only: ['codex'] });
  check('codex through npx: time for the first download', h.text('.codex/config.toml').includes('args = ["-y", "reasonboard"]\nstartup_timeout_sec = 60\n'), h.text('.codex/config.toml'));
}
check('through npx: the package is registered, not the cache path', launchCommand('/home/u/.npm/_npx/ab12/node_modules/reasonboard/dist/index.js', 'linux').args.join(' ') === '-y reasonboard' && launchCommand('C:\\u\\_npx\\ab\\index.js', 'win32').command === 'cmd');

{
  // the permissions question is separate and optional
  const files = { [AG]: '{}', '.codex/config.toml': '' };
  const opts = (h) => ({ home: h.dir, env: {}, platform: 'linux', launch, run: () => ({ ok: true, out: '' }) });
  const run = async (args, answers = []) => {
    const h = home(files);
    const asked = [];
    const r = await quiet(() => setupCommand(args, { ...opts(h), ask: async (q) => (asked.push(q), answers[asked.length - 1] ?? false) }));
    return { h, asked, ...r, registered: h.text('.codex/config.toml').includes('[mcp_servers.reasonboard]'), allowed: h.text('.codex/config.toml').includes('approve') || h.text(AG).includes('reasonboard') };
  };
  const only = await run([], [true, false]);
  check('yes to registering, no to the tools -> only registered', only.registered && !only.allowed && only.asked.length === 2 && only.out.includes('reasonboard allow'), only.out);
  check('the rule and its file are shown before asking', only.out.includes('mcp(reasonboard/*) in permissions.allow') && only.out.includes(join(only.h.dir, AG)), only.out);
  const both = await run([], [true, true]);
  check('yes to both -> registered and allowed', both.registered && both.allowed);
  const no = await run(['--no-allow'], [true]);
  check('--no-allow: one question, no rule', no.asked.length === 1 && no.registered && !no.allowed);
  const flag = await run(['--allow'], [true]);
  check('--allow: one question, with the rule', flag.asked.length === 1 && flag.registered && flag.allowed);
  const yes = await run(['--yes']);
  check('--yes only registers', !yes.asked.length && yes.registered && !yes.allowed && yes.out.includes('reasonboard allow'), yes.out);
  const all = await run(['--yes', '--allow']);
  check('--yes --allow: both, without asking', !all.asked.length && all.registered && all.allowed);
  const clash = await run(['--allow', '--no-allow']);
  check('--allow with --no-allow -> exit 1, nothing changed', clash.code === 1 && !clash.registered);
  const dry = await run(['--dry-run']);
  check('--dry-run shows both parts and writes nothing', dry.out.includes('register reasonBoard') && dry.out.includes('permissions.allow') && !dry.registered && !dry.allowed);
  const later = await quiet(() => setupCommand([], { ...opts(only.h), ask: async () => true }));
  check('run again: only the tools are left to offer', later.code === 0 && only.h.text(AG).includes('mcp(reasonboard/*)'), later.out);
}

// ---------- uninstall ----------
{
  // every item of every layout, one at a time: valid JSON, only that item gone, every comment about another one kept
  const layouts = [
    '["a"]', '["a",]', '["a", "b", "c"]', '["a", "b", "c",]', '[\n  "a",\n  "b",\n  "c"\n]', '[\r\n  "a",\r\n  "b",\r\n]',
    '[\n  "a", // 1\n  // 2\n  "b", // 3\n  // 4\n  "c" // 5\n  // 6\n]', '[ "a" /* 1, */ , "b" /* 2 */ ]', '[\n  "a", // 1\n  "b"]',
  ];
  const wrong = [];
  for (const list of layouts)
    for (const text of [`{ "k": ${list} }`, `{ "k": ${list.replace(/^\[/, '{').replace(/\]$/, '}').replace(/"(\w)"/g, '"$1": { "x": [1, 2] }')} }`]) {
      const isList = text.includes('[ "a"') || /"k": \[/.test(text);
      const value = parse(text, [], { allowTrailingComma: true }).k;
      for (const key of isList ? value.keys() : Object.keys(value)) {
        const errors = [];
        const out = remove(text, ['k', key]);
        const got = parse(out, errors, { allowTrailingComma: true })?.k;
        const want = isList ? value.filter((_, i) => i !== key) : Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
        const comments = (t) => (t.match(/\/\/ \d|\/\* \d/g) ?? []).length;
        if (errors.length || JSON.stringify(got) !== JSON.stringify(want) || comments(out) < comments(text) - 1) wrong.push(`${text} - ${key} -> ${out}`);
      }
    }
  check('removing an entry leaves valid JSON and the rest as it was, in any layout', !wrong.length, wrong.join('\n'));
}
{
  const before = {
    [AG]: '{\n  // mine\n  "permissions": { "allow": ["command(git)"], "deny": ["command(sudo)"] }\n}\n',
    '.gemini/config/mcp_config.json': '{\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n',
    '.codex/config.toml': 'model = "m"\n\n[mcp_servers.other]\ncommand = "x"\n',
    '.cursor/mcp.json': '{\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n',
    '.cursor/permissions.json': '{\n  "mcpAllowlist": ["github:*"]\n}\n',
    '.cline/data/settings/cline_mcp_settings.json': '{\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n',
    '.config/zed/settings.json': '// Zed\n{\n  "theme": "One",\n  "context_servers": {\n    "other": {}\n  },\n  "agent": { "tool_permissions": { "default": "confirm", "tools": { "terminal": { "default": "deny" } } } }\n}\n',
    '.config/opencode/opencode.jsonc': '{\n  // oc\n  "mcp": {\n    "other": { "type": "local" }\n  }\n}\n',
  };
  const h = home(before);
  const o = { home: h.dir, env: {}, platform: 'linux', launch, run: () => ({ ok: true, out: '1.0.0' }) };
  setup({ ...o, allowTools: true });
  const all = () => Object.keys(before).map((f) => h.text(f));
  const installed = all();
  check('(setup wrote to every file)', installed.every((t) => t.includes('reasonboard')));
  const plan = planUninstall(o);
  check('the plan finds every registration and separate rule', plan.filter((p) => p.server).length === 6 && plan.filter((p) => p.rule).map((p) => p.id).join() === 'antigravity,cursor,zed', JSON.stringify(plan));
  const dry = await quiet(() => uninstallCommand(['--dry-run'], o));
  const no = await quiet(() => uninstallCommand([], { ...o, ask: async () => false }));
  check('uninstall --dry-run, or answering no, changes nothing', dry.code === 0 && no.out.includes('Nothing was changed') && all().join() === installed.join());
  await quiet(() => uninstallCommand(['cursor', '--yes'], o));
  check('uninstall cursor: only cursor', !h.text('.cursor/mcp.json').includes('reasonboard') && h.text('.codex/config.toml').includes('reasonboard'));
  const r = await quiet(() => uninstallCommand([], { ...o, ask: async () => true }));
  check('uninstall: reasonBoard is gone everywhere', r.code === 0 && all().every((t) => !t.includes('reasonboard')), all().join('\n---\n'));
  check('...with your settings and comments as they were', Object.entries(before).every(([f, t]) => (f.endsWith('.toml') ? h.text(f) === t : JSON.stringify(parse(t)) === JSON.stringify(h.json(f)))) && h.text(AG).includes('// mine') && h.text('.config/zed/settings.json').startsWith('// Zed') && h.text('.config/opencode/opencode.jsonc').includes('// oc'), all().join('\n---\n'));
  const again = await quiet(() => uninstallCommand([], { ...o, ask: async () => { throw new Error('asked'); } }));
  check('uninstall again: nothing to remove', again.code === 0 && again.out.includes('Nothing to remove'), again.out);
}
{
  const h = home({ '.cursor/mcp.json': REG, '.gemini/settings.json': '{ "mcpServers": { "reasonboard": { "trust": true } }, "ui": 1 }', '.config/opencode/opencode.json': '{ "mcp": { "servers": { "reasonboard": {} } } }' });
  const o = { home: h.dir, env: {}, platform: 'linux', run: () => ({ ok: true, out: '' }) };
  h.run({ only: ['cursor'] });
  uninstall(o);
  check("cursor: a list left empty goes too, or it would replace the one in Cursor's settings", h.json('.cursor/permissions.json').mcpAllowlist === undefined, h.text('.cursor/permissions.json'));
  check('gemini and opencode 2: the entry goes, with its rule', !h.text('.gemini/settings.json').includes('trust') && h.json('.gemini/settings.json').ui === 1 && !h.text('.config/opencode/opencode.json').includes('reasonboard'));
}
{
  const T = '[a]\r\nx = 1\r\n\r\n[mcp_servers.reasonboard]\r\nargs = [\r\n  "y",\r\n]\r\n\r\n[mcp_servers.reasonboard.env]\r\nA = "1"\r\n\r\n# about b\r\n[b]\r\ny = 2\r\n\r\n[mcp_servers."reasonboard".tools.x]\r\nz = 1\r\n';
  const h = home({ '.codex/config.toml': T });
  const o = { home: h.dir, env: {}, platform: 'linux' };
  uninstall(o);
  check("codex: its table and the ones under it, not the next table's comment; CRLF kept", h.text('.codex/config.toml') === '[a]\r\nx = 1\r\n\r\n# about b\r\n[b]\r\ny = 2\r\n', JSON.stringify(h.text('.codex/config.toml')));
  const inline = '[mcp_servers]\nreasonboard = { command = "node" }\n';
  const h2 = home({ '.codex/config.toml': inline });
  const r = uninstall({ ...o, home: h2.dir }).find((p) => p.id === 'codex');
  check('codex: a form it does not edit is left alone, and said', r.notes[0]?.includes('codex mcp remove') && h2.text('.codex/config.toml') === inline);
}
{
  const settings = '{ "permissions": { "allow": ["Bash(ls)", "mcp__reasonboard__*", "mcp__reasonboard__wait_decision", "mcp__reasonboardx__a"], "deny": ["mcp__reasonboard__close_decision"] } }';
  const files = { '.claude.json': JSON.stringify({ mcpServers: { reasonboard: {} }, projects: { '/p': { mcpServers: { reasonboard: {} } } } }), '.claude/settings.json': settings };
  const h = home(files);
  const o = { home: h.dir, env: {}, platform: 'linux' };
  const calls = [];
  const r = uninstall({ ...o, run: (bin, args) => (calls.push([bin, ...args].join(' ')), { ok: true, out: '' }) }).find((p) => p.id === 'claude');
  const p = h.json('.claude/settings.json').permissions;
  check('claude: "claude mcp remove" for the user, and a note for the project', calls.join() === 'claude mcp remove --scope user reasonboard' && r.notes[0].includes('/p') && h.text('.claude.json') === files['.claude.json']);
  check("claude: its allow rules go; other servers' and your deny rules stay", p.allow.join() === 'Bash(ls),mcp__reasonboardx__a' && p.deny.length === 1, h.text('.claude/settings.json'));
  const h2 = home(files);
  const bad = await quiet(() => uninstallCommand(['--yes'], { ...o, home: h2.dir, run: () => ({ ok: false, out: 'boom' }) }));
  check('claude: a failed removal is reported, exit 1', bad.code === 1 && bad.out.includes('boom'), bad.out);
}
{
  const broken = '{ "mcpServers": { "reasonboard": { }';
  const h = home({ '.cursor/mcp.json': broken, '.gemini/settings.json': '{ nope' });
  const r = await quiet(() => uninstallCommand(['--yes'], { home: h.dir, env: {}, platform: 'linux' }));
  check('uninstall: a file that does not parse is left alone and reported, only if it names reasonBoard', r.code === 1 && r.out.includes('Cursor') && !r.out.includes('Gemini') && h.text('.cursor/mcp.json') === broken, r.out);
}

rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
