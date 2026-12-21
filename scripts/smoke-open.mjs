// Smoke test for opening the browser and detecting the editor on each OS (run after `npm run build`).
// Nothing really opens: stand-ins for the OS's own commands record the URL they get.
// Usage: node scripts/smoke-open.mjs
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCommands } from '../dist/open.js';
import { resolveProjectRoot } from '../dist/files.js';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
  if (!ok) failed++;
};
const URL_ = 'http://127.0.0.1:1234/d/x?t=a&b=1';
const names = (...a) => openCommands(URL_, ...a).map(([cmd]) => cmd).join();
const X = { DISPLAY: ':0' };

check('windows: rundll32', names('win32', {}, false) === 'rundll32');
check('macOS: open', names('darwin', {}, false) === 'open');
check('linux, X11 or Wayland: xdg-open, then gio', names('linux', X, false) === 'xdg-open,gio' && names('linux', { WAYLAND_DISPLAY: 'wayland-0' }, false) === 'xdg-open,gio');
check('linux without a desktop: nothing to run', names('linux', {}, false) === '');
check('a remote VS Code terminal: its helper', names('linux', { BROWSER: '/srv/bin/browser.sh' }, false) === '/srv/bin/browser.sh');
check('$BROWSER with arguments is left to xdg-open', names('linux', { ...X, BROWSER: 'firefox %s' }, false) === 'xdg-open,gio');
check('WSL: the Windows browser', names('linux', {}, true) === 'wslview,rundll32.exe');
check('the URL is one plain argument everywhere', ['win32', 'darwin', 'linux'].every((p) => openCommands(URL_, p, X, false).every(([, args]) => args.at(-1) === URL_)));

if (process.platform !== 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'reasonboard-open-'));
  const log = join(dir, 'log');
  const stub = (name, code) => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit ${code}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const child = `const { tryOpenBrowser } = await import(${JSON.stringify(new URL('../dist/open.js', import.meta.url).href)});
    const { currentEditor } = await import(${JSON.stringify(new URL('../dist/editor.js', import.meta.url).href)});
    tryOpenBrowser(${JSON.stringify(URL_)}); setTimeout(() => console.log(currentEditor().id), 1500);`;
  const run = (env) => {
    rmSync(log, { force: true });
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], { env: { HOME: homedir(), PATH: `${dir}:/usr/bin:/bin`, ...env }, encoding: 'utf8', timeout: 20_000 });
    return { lines: existsSync(log) ? readFileSync(log, 'utf8').trim() : '', out: r.stdout.trim(), err: r.stderr };
  };
  for (const c of ['open', 'xdg-open', 'gio', 'wslview']) stub(c, 0);
  const wsl = process.platform === 'linux' && /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'));
  const first = process.platform === 'darwin' ? 'open' : wsl ? 'wslview' : 'xdg-open';
  const ok = run(X);
  check(`really runs ${first}, once, with the whole URL`, ok.lines === `${first} ${URL_}`, ok.lines + ok.err);

  if (process.platform === 'linux') {
    if (!wsl) {
      stub('xdg-open', 3);
      const next = run(X);
      check('xdg-open fails: gio is tried', next.lines === `xdg-open ${URL_}\ngio open ${URL_}`, next.lines);
      stub('xdg-open', 0);
    }
    // The client keeps its display and editor variables to itself, as the MCP SDK does.
    const client = `const r = require('node:child_process').spawnSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(child)}], { env: { HOME: process.env.HOME, PATH: process.env.PATH }, encoding: 'utf8' }); process.stdout.write(r.stdout); process.stderr.write(r.stderr);`;
    rmSync(log, { force: true });
    const r = spawnSync(process.execPath, ['-e', client], { env: { HOME: homedir(), PATH: `${dir}:/usr/bin:/bin`, WAYLAND_DISPLAY: 'wayland-9', TERM_PROGRAM: 'zed' }, encoding: 'utf8', timeout: 20_000 });
    check('a client that passes few variables: the browser still opens', existsSync(log) && readFileSync(log, 'utf8').includes(URL_), r.stderr);
    check('...and the editor is still detected', r.stdout.trim() === 'zed', r.stdout + r.stderr);
  }
  rmSync(dir, { recursive: true, force: true });
}

// The home folder is not a project. Only Windows and macOS ignore case when they compare paths.
const upper = await resolveProjectRoot(homedir().toUpperCase());
check('the home folder in another case', !upper.ok && (process.platform === 'linux' ? homedir().toUpperCase() === homedir() || upper.error.includes('does not exist') : upper.error.includes('home folder')), upper.error);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
