// Smoke test for the local HTTP server (run after `npm run build`).
// Usage: node scripts/smoke-http.mjs
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { createPending, removePending } from '../dist/store.js';
import { getOrigin, stopServer } from '../dist/http.js';

const payload = JSON.parse(readFileSync(new URL('../examples/zustand-to-jotai.json', import.meta.url), 'utf8'));
const d = createPending(payload);
const origin = await getOrigin();
const { port } = new URL(origin);

// Raw http.request so we can control the Host header (fetch forbids it).
const get = (path, headers = {}, method = 'GET') =>
  new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed++;
};

const page = await get(`/d/${d.id}?t=${d.token}`);
check('page with valid token -> 200 html', page.status === 200 && page.headers['content-type'].startsWith('text/html'));
const csp = page.headers['content-security-policy'] ?? '';
check("page CSP: script-src 'self', no unsafe-inline", /script-src 'self'/.test(csp) && !csp.includes('unsafe-inline'));
check('page loads app.js + styles.css', page.body.includes('/assets/app.js') && page.body.includes('/assets/styles.css'));
const js = await get('/assets/app.js');
check('app.js served as javascript', js.status === 200 && js.headers['content-type'].startsWith('text/javascript'));
check('styles.css served as css', (await get('/assets/styles.css')).headers['content-type']?.startsWith('text/css') === true);
check('app.js never uses innerHTML', !/\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML\s*\(|document\.write\s*\(|setAttribute\(\s*['"]style/.test(js.body));
for (const name of ['shared.js', 'dive.js', 'blocks.js', 'panel.js', 'export.js', 'picker.js', 'decision-bar.js', 'i18n.js', 'zoom.js']) {
  const a = await get(`/assets/${name}`);
  check(`${name} served as javascript, no HTML assignment`, a.status === 200 && a.headers['content-type'].startsWith('text/javascript') && !/\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML\s*\(|document\.write\s*\(|setAttribute\(\s*['"]style/.test(a.body));
}
const logo = await get('/assets/logo.svg');
check('logo.svg served as an image', logo.status === 200 && logo.headers['content-type'] === 'image/svg+xml' && page.body.includes('/assets/logo.svg'));
const fonts = [...(await get('/assets/styles.css')).body.matchAll(/url\("([^"]+\.woff2)"\)/g)].map((m) => m[1]);
const bytes = await Promise.all(fonts.map(async (f) => Buffer.from(await (await fetch(origin + f)).arrayBuffer())));
check('the fonts in styles.css are served intact', fonts.length === 4 && bytes.every((b, i) => b.equals(readFileSync(new URL(`../ui/${fonts[i].slice('/assets/'.length)}`, import.meta.url)))));
check('page CSP: fonts only from here', /font-src 'self'/.test(csp));
check('dive.html is not served as an asset', (await get('/assets/dive.html')).status === 404);
check('unknown asset -> 404', (await get('/assets/evil.js')).status === 404);
check('asset traversal -> 404', (await get('/assets/../src/index.ts')).status === 404);
check('index.html not served as asset', (await get('/assets/index.html')).status === 404);
check('page is no-store', page.headers['cache-control'] === 'no-store');
check('page has no CORS header', page.headers['access-control-allow-origin'] === undefined);

const api = await get(`/api/decisions/${d.id}`, { 'x-reasonboard-token': d.token });
check('api with valid token -> 200 json', api.status === 200 && JSON.parse(api.body).request.title === payload.title);

check('page without token -> 404', (await get(`/d/${d.id}`)).status === 404);
check('page with wrong token -> 404', (await get(`/d/${d.id}?t=${'x'.repeat(d.token.length)}`)).status === 404);
check('page with short token -> 404', (await get(`/d/${d.id}?t=abc`)).status === 404);
check('api without token -> 404', (await get(`/api/decisions/${d.id}`)).status === 404);
check('api with wrong token -> 404', (await get(`/api/decisions/${d.id}`, { 'x-reasonboard-token': 'nope' })).status === 404);
check('unknown id -> 404', (await get(`/d/${'0'.repeat(16)}?t=${d.token}`)).status === 404);
check('unknown vs wrong-token bodies identical (no oracle)',
  (await get(`/d/${'0'.repeat(16)}?t=${d.token}`)).body === (await get(`/d/${d.id}?t=wrong`)).body);
check('foreign Host header -> 403 (DNS rebinding)', (await get(`/d/${d.id}?t=${d.token}`, { Host: 'evil.example:80' })).status === 403);
check('localhost Host header allowed', (await get(`/d/${d.id}?t=${d.token}`, { Host: `localhost:${port}` })).status === 200);
check('POST -> 405', (await get(`/d/${d.id}?t=${d.token}`, {}, 'POST')).status === 405);
check('unknown path -> 404', (await get('/nope')).status === 404);
check('path traversal -> 404', (await get('/d/../../etc/passwd')).status === 404);

removePending(d.id);
check('removed decision -> 404', (await get(`/d/${d.id}?t=${d.token}`)).status === 404);

const expired = createPending(payload, -1);
check('expired decision -> 404', (await get(`/d/${expired.id}?t=${expired.token}`)).status === 404);

check('bound to 127.0.0.1 only', origin.startsWith('http://127.0.0.1:'));

// A decision about another project than the session's (projectRoot): its files, its editor links
{
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');
  const { tmpdir, homedir } = await import('node:os');
  const { join, parse } = await import('node:path');
  const { resolveProjectRoot, DEFAULT_ROOT } = await import('../dist/files.js');
  const other = mkdtempSync(join(tmpdir(), 'reasonboard-other-'));
  mkdirSync(join(other, 'server'));
  writeFileSync(join(other, 'server', 'db.ts'), 'export const db = 1;\n');
  writeFileSync(join(other, '.env'), 'SECRET=1\n');

  check('no projectRoot -> the default root', (await resolveProjectRoot()).ok && (await resolveProjectRoot()).root === DEFAULT_ROOT);
  check('projectRoot: an existing folder -> ok', (await resolveProjectRoot(other)).ok);
  check('projectRoot: relative path -> error', !(await resolveProjectRoot('dental-site')).ok);
  check('projectRoot: missing folder -> error', !(await resolveProjectRoot(join(other, 'nope'))).ok);
  check('projectRoot: a file -> error', !(await resolveProjectRoot(join(other, 'server', 'db.ts'))).ok);
  check('projectRoot: drive root -> error', !(await resolveProjectRoot(parse(other).root)).ok);
  check('projectRoot: home folder -> error', !(await resolveProjectRoot(homedir())).ok);

  const od = createPending(payload, undefined, other);
  const tok = { 'x-reasonboard-token': od.token };
  const json = async (path, headers) => JSON.parse((await get(path, headers)).body);
  const ws = (await json(`/api/decisions/${od.id}`, tok)).workspace;
  check('the page gets the decision\'s own project as workspace root', ws?.root === other.replace(/\\/g, '/'), JSON.stringify(ws));
  const tree = await json(`/api/decisions/${od.id}/tree`, tok);
  check('the file tree is the other project\'s', tree?.files?.includes('server/db.ts') && !tree.files.includes('package.json'), JSON.stringify(tree));
  const sd = createPending(payload); // no projectRoot: the session's project
  const own = await json(`/api/decisions/${sd.id}/tree`, { 'x-reasonboard-token': sd.token });
  removePending(sd.id);
  check('another decision keeps the session\'s project', own?.files?.includes('package.json'));
  removePending(od.id);
  rmSync(other, { recursive: true, force: true });
}

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
