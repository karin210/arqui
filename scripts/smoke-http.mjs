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
for (const name of ['shared.js', 'dive.js', 'blocks.js', 'panel.js', 'export.js', 'picker.js', 'decision-bar.js']) {
  const a = await get(`/assets/${name}`);
  check(`${name} served as javascript, no HTML assignment`, a.status === 200 && a.headers['content-type'].startsWith('text/javascript') && !/\.(innerHTML|outerHTML)\s*[+]?=|insertAdjacentHTML\s*\(|document\.write\s*\(|setAttribute\(\s*['"]style/.test(a.body));
}
check('dive.html is not served as an asset', (await get('/assets/dive.html')).status === 404);
check('unknown asset -> 404', (await get('/assets/evil.js')).status === 404);
check('asset traversal -> 404', (await get('/assets/../src/index.ts')).status === 404);
check('index.html not served as asset', (await get('/assets/index.html')).status === 404);
check('page is no-store', page.headers['cache-control'] === 'no-store');
check('page has no CORS header', page.headers['access-control-allow-origin'] === undefined);

const api = await get(`/api/decisions/${d.id}`, { 'x-arqui-token': d.token });
check('api with valid token -> 200 json', api.status === 200 && JSON.parse(api.body).request.title === payload.title);

check('page without token -> 404', (await get(`/d/${d.id}`)).status === 404);
check('page with wrong token -> 404', (await get(`/d/${d.id}?t=${'x'.repeat(d.token.length)}`)).status === 404);
check('page with short token -> 404', (await get(`/d/${d.id}?t=abc`)).status === 404);
check('api without token -> 404', (await get(`/api/decisions/${d.id}`)).status === 404);
check('api with wrong token -> 404', (await get(`/api/decisions/${d.id}`, { 'x-arqui-token': 'nope' })).status === 404);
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

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
