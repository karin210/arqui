// Smoke test for the npm package (run after `npm run build`): pack it, install it in an empty folder outside the
// repo, and run it the way users do. It needs the network, so it isn't part of `npm test`.
// Usage: node scripts/smoke-package.mjs
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
  if (!ok) failed++;
};
const repo = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'reasonboard-package-'));
const home = join(dir, 'home'); // setup looks here, never at your own settings
const app = join(dir, 'app');
mkdirSync(join(home, '.codex'), { recursive: true });
mkdirSync(app);
writeFileSync(join(app, 'package.json'), '{ "private": true }');
const sh = (cmd, cwd, env = {}) => {
  try {
    return { ok: true, out: execSync(cmd, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { ok: false, out: `exit ${e.status}, signal ${e.signal}: ${e.stdout ?? ''}${e.stderr ?? ''}${e.message}` };
  }
};

const pack = sh(`npm pack --silent --pack-destination "${dir}"`, repo);
const tgz = join(dir, `reasonboard-${version}.tgz`);
check('npm pack', pack.ok, pack.out);
const install = sh(`npm install --no-audit --no-fund "${tgz}"`, app);
check('installs in an empty project', install.ok, install.out);

const env = { HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex') };
const setup = sh('npx --no-install reasonboard setup codex --yes --allow', app, { ...env, npm_config_cache: join(dir, 'cache') });
const toml = setup.ok ? readFileSync(join(home, '.codex', 'config.toml'), 'utf8') : '';
check('the reasonboard command runs setup', toml.includes('[mcp_servers.reasonboard]') && toml.includes('approve'), setup.out);

const removed = sh('npx --no-install reasonboard uninstall codex --yes', app, { ...env, npm_config_cache: join(dir, 'cache') });
check('...and uninstall', removed.ok && !readFileSync(join(home, '.codex', 'config.toml'), 'utf8').includes('reasonboard'), removed.out);

const server = spawn(process.execPath, [join(app, 'node_modules', 'reasonboard', 'dist', 'index.js')], { stdio: ['pipe', 'pipe', 'ignore'] });
const reply = await new Promise((resolve) => {
  let text = '';
  const timer = setTimeout(() => resolve(''), 15_000);
  server.stdout.on('data', (b) => {
    text += b;
    if (text.includes('\n')) clearTimeout(timer), resolve(text);
  });
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } })}\n`);
});
check('the installed server answers, with the package version', reply.includes(`"version":"${version}"`), reply);
const gone = new Promise((resolve) => server.once('exit', resolve));
server.kill();
await gone;

rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
