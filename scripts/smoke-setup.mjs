// Smoke test for `reasonboard setup` and `reasonboard allow` (run after `npm run build`). Works on a throwaway home folder: your own
// settings are never read or written.
// Usage: node scripts/smoke-setup.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'jsonc-parser';
import { allow } from '../dist/allow.js';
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
  const yes = cliRaw('setup', '--yes');
  const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  check('setup --yes end to end: registers this copy of reasonBoard and allows it', yes.status === 0 && h.text('.codex/config.toml') === `model = "m"\n\n[mcp_servers.reasonboard]\ndefault_tools_approval_mode = "approve"\ncommand = "node"\nargs = [${JSON.stringify(entry)}]\n`, h.text('.codex/config.toml') + yes.stdout + yes.stderr);
  check('setup again: nothing to change', cliRaw('setup', '--yes').stdout.includes('Nothing to change'));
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

  const one = setup({ ...o, only: ['cursor'] });
  check('only cursor: the other agents are not touched', one.length === 1 && h.json(AG).permissions === undefined && h.text('.codex/config.toml') === '');
  check('cursor: registered, its allowlist file not started unasked', h.json('.cursor/mcp.json').mcpServers.reasonboard.command === 'node' && !h.has('.cursor/permissions.json') && one[0].allow === 'manual');

  const asked = [];
  const yes = await quiet(() => setupCommand([], { ...o, ask: async (q) => (asked.push(q), true) }));
  check('one question, plus one for the cursor list', yes.code === 0 && asked.length === 2 && asked[1].includes('Cursor'), yes.out);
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
  setup({ home: h.dir, env: {}, platform: 'linux', launch, allowTools: false });
  check('--no-allow only registers', h.json('.gemini/config/mcp_config.json').mcpServers.reasonboard && h.text(AG) === '{}');
}
{
  // Claude Code registers through its own command
  const h = home({ 'bin/claude': '' });
  const o = { home: h.dir, env: { PATH: join(h.dir, 'bin') }, platform: 'linux', launch };
  const calls = [];
  const fail = setup({ ...o, run: () => ({ ok: false, out: 'boom' }) });
  check('claude: a failed registration is reported and adds no rule', fail[0].error.includes('boom') && !h.has('.claude/settings.json'));
  const ok = setup({ ...o, run: (bin, args) => (calls.push([bin, ...args]), { ok: true, out: '' }) });
  check('claude: "claude mcp add" for the user, then the rule', calls[0].join(' ') === 'claude mcp add --scope user reasonboard -- node /x y/index.js' && ok[0].allow === 'added' && h.json('.claude/settings.json').permissions.allow[0] === 'mcp__reasonboard__*');
}
{
  const h = home({ '.codex/config.toml': '' });
  setup({ home: h.dir, env: {}, platform: 'linux', launch: { command: 'npx', args: ['-y', 'reasonboard'] }, only: ['codex'] });
  check('codex through npx: time for the first download', h.text('.codex/config.toml').includes('args = ["-y", "reasonboard"]\nstartup_timeout_sec = 60\n'), h.text('.codex/config.toml'));
}
check('through npx: the package is registered, not the cache path', launchCommand('/home/u/.npm/_npx/ab12/node_modules/reasonboard/dist/index.js', 'linux').args.join(' ') === '-y reasonboard' && launchCommand('C:\\u\\_npx\\ab\\index.js', 'win32').command === 'cmd');

rmSync(root, { recursive: true, force: true });
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
