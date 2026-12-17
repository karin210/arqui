// Smoke test for the browser handoff (run after `npm run build`).
// Plays the "browser" with raw HTTP so no real browser opens.
// Usage: node scripts/smoke-handoff.mjs
import { request } from 'node:http';
import { readFileSync } from 'node:fs';

process.env.ARQUI_NO_OPEN = '1';
const { runDecision } = await import('../dist/handoff.js');
const { getOrigin, stopServer } = await import('../dist/http.js');

const payload = JSON.parse(readFileSync(new URL('../examples/zustand-to-jotai.json', import.meta.url), 'utf8'));
const { port } = new URL(await getOrigin());

function http(method, path, { token, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { Host: `127.0.0.1:${port}`, ...headers };
    if (token) h['x-arqui-token'] = token;
    const r = request({ host: '127.0.0.1', port, path, method, headers: h }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}
const JSON_CT = { 'content-type': 'application/json' };
const post = (info, kind, obj, extra = {}) =>
  http('POST', `/api/decisions/${info.id}/${kind}`, { token: info.token, headers: { ...JSON_CT, ...extra }, body: JSON.stringify(obj) });

function start(opts = {}) {
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));
  const progress = [];
  const run = runDecision(payload, { ...opts, progress: (m) => progress.push(m), onReady: resolveReady });
  return { run, ready, progress };
}

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !extra ? '' : '  -> ' + extra}`);
  if (!ok) failed++;
};

// 1. Developer picks an option
{
  const s = start();
  const info = await s.ready;
  const st = await http('GET', `/api/decisions/${info.id}`, { token: info.token });
  check('status is pending before the click', st.json?.status === 'pending');
  const r = await post(info, 'submit', { optionId: 'jotai', rationale: '  because atoms  ' });
  check('submit -> 200', r.status === 200, r.text);
  const { outcome } = await s.run;
  check('outcome decided with option + trimmed rationale',
    outcome.status === 'decided' && outcome.optionId === 'jotai' && outcome.rationale === 'because atoms', JSON.stringify(outcome));
  check('status is decided afterwards', (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json?.status === 'decided');
  const again = await post(info, 'submit', { optionId: 'stay-zustand' });
  check('second submit -> 409 (first outcome wins)', again.status === 409);
  check('cancel after decided -> 409', (await post(info, 'cancel', {})).status === 409);
}

// 2. Developer cancels
{
  const s = start();
  const info = await s.ready;
  check('cancel -> 200', (await post(info, 'cancel', {})).status === 200);
  check('outcome cancelled', (await s.run).outcome.status === 'cancelled');
}

// 3. Invalid input is rejected without settling
{
  const s = start();
  const info = await s.ready;
  check('unknown optionId -> 400', (await post(info, 'submit', { optionId: 'redux' })).status === 400);
  check('missing optionId -> 400', (await post(info, 'submit', {})).status === 400);
  check('garbage JSON -> 400', (await http('POST', `/api/decisions/${info.id}/submit`, { token: info.token, headers: JSON_CT, body: '{nope' })).status === 400);
  check('no token -> 404', (await http('POST', `/api/decisions/${info.id}/submit`, { headers: JSON_CT, body: '{}' })).status === 404);
  check('wrong token -> 404', (await http('POST', `/api/decisions/${info.id}/submit`, { token: 'x', headers: JSON_CT, body: '{}' })).status === 404);
  check('foreign Origin -> 403', (await post(info, 'submit', { optionId: 'jotai' }, { Origin: 'http://evil.example' })).status === 403);
  check('own Origin accepted for cancel-less probe', (await post(info, 'submit', { optionId: 'redux' }, { Origin: `http://127.0.0.1:${port}` })).status === 400);
  check('text/plain -> 415 (no simple-form CSRF)', (await http('POST', `/api/decisions/${info.id}/submit`, { token: info.token, headers: { 'content-type': 'text/plain' }, body: '{"optionId":"jotai"}' })).status === 415);
  check('oversized body -> 413', (await post(info, 'submit', { optionId: 'jotai', rationale: 'x'.repeat(70_000) })).status === 413);
  check('GET on submit route -> 405', (await http('GET', `/api/decisions/${info.id}/submit`, { token: info.token })).status === 405);
  check('still pending after all the bad requests', (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json?.status === 'pending');
  check('valid submit still works afterwards', (await post(info, 'submit', { optionId: 'stay-zustand' })).status === 200);
  check('outcome decided stay-zustand', (await s.run).outcome.optionId === 'stay-zustand');
}

// 4. Timeout
{
  const s = start({ timeoutMs: 150 });
  const info = await s.ready;
  check('outcome timeout', (await s.run).outcome.status === 'timeout');
  const late = await post(info, 'submit', { optionId: 'jotai' });
  check('late click after timeout -> 409', late.status === 409 && late.json?.status === 'timeout');
}

// 5. Agent cancels / disconnects
{
  const ac = new AbortController();
  const s = start({ signal: ac.signal });
  const info = await s.ready;
  ac.abort();
  check('outcome aborted', (await s.run).outcome.status === 'aborted');
  check('click after abort -> 409', (await post(info, 'submit', { optionId: 'jotai' })).status === 409);
}
{
  const ac = new AbortController();
  ac.abort();
  check('already-aborted signal settles immediately', (await start({ signal: ac.signal }).run).outcome.status === 'aborted');
}

// 6. Progress: the URL first, then heartbeats
{
  const s = start({ heartbeatMs: 40, timeoutMs: 300 });
  const info = await s.ready;
  await s.run;
  check('first progress message contains the URL', s.progress[0]?.includes(info.url) === true, s.progress[0]);
  check('heartbeats were sent while waiting', s.progress.length >= 3, `${s.progress.length} messages`);
}

// 7. A throwing progress callback must not break the decision
{
  let ready;
  const readyP = new Promise((r) => (ready = r));
  const run = runDecision(payload, { timeoutMs: 100, progress: () => { throw new Error('boom'); }, onReady: ready });
  await readyP;
  check('progress that throws does not break the wait', (await run).outcome.status === 'timeout');
}

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
