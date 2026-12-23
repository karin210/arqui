// Smoke test for the browser handoff (run after `npm run build`).
// Plays the "browser" with raw HTTP so no real browser opens.
// Usage: node scripts/smoke-handoff.mjs
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.REASONBOARD_NO_OPEN = '1';
process.env.REASONBOARD_REWAIT_MS = '300'; // how long the agent's next call may take before the page says so
process.env.REASONBOARD_BUSY_MS = '300';
const { runDecision, continueDecision, waitDecision, closeDecision } = await import('../dist/handoff.js');
const { recordInstructions } = await import('../dist/record.js');
const { getOrigin, stopServer } = await import('../dist/http.js');

const payload = JSON.parse(readFileSync(new URL('../examples/zustand-to-jotai.json', import.meta.url), 'utf8'));
const { port } = new URL(await getOrigin());

function http(method, path, { token, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { Host: `127.0.0.1:${port}`, ...headers };
    if (token) h['x-reasonboard-token'] = token;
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
  check('a reason over 2000 characters -> 400', (await post(info, 'submit', { optionId: 'jotai', rationale: 'x'.repeat(2001) })).status === 400);
  const r = await post(info, 'submit', { optionId: 'jotai', rationale: '  because atoms  ' });
  check('submit -> 200', r.status === 200, r.text);
  const { outcome, decision } = await s.run;
  check('the record is on unless turned off', outcome.record === undefined);
  check('the reason arrives trimmed', outcome.rationale === 'because atoms', JSON.stringify(outcome));
  const text = recordInstructions(decision, outcome);
  const chosen = payload.options.find((o) => o.id === 'jotai');
  const top = [...payload.criteria].sort((a, b) => (b.weight ?? 3) - (a.weight ?? 3))[0];
  check('record: project, conventions and the docs/ fallback', text.includes(decision.projectRoot) && text.includes("project's conventions") && text.includes('create docs/'));
  check('record: built on the reason, without quoting or attributing it', text.includes('do not quote it') && text.includes('Never "the user/developer chose"') && !text.includes('blockquote'));
  check('record: the pros, cons and top criterion shown in the view', text.includes(chosen.pros[0]) && text.includes(chosen.cons[0]) && text.includes(`- ${top.name} (importance`), text);
  const bare = recordInstructions(decision, { ...outcome, rationale: undefined });
  check('record: without a reason, still recorded, and the record does not mention it', bare.startsWith('RECORD THE DECISION') && bare.includes('do not mention in the record that none was given'));
  check('outcome decided with the option, from the view',
    outcome.status === 'decided' && outcome.optionId === 'jotai' && outcome.via === 'view', JSON.stringify(outcome));
  check('status is decided afterwards', (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json?.status === 'decided');
  const again = await post(info, 'submit', { optionId: 'stay-zustand' });
  check('second submit -> 409 (first outcome wins)', again.status === 409);
  check('stop after decided -> 409', (await post(info, 'stop', {})).status === 409);
}

// 2. Developer stops the task
{
  const s = start();
  const info = await s.ready;
  check('stop -> 200', (await post(info, 'stop', {})).status === 200);
  check('outcome stopped', (await s.run).outcome.status === 'stopped');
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
  check('oversized body -> 413', (await post(info, 'submit', { optionId: 'jotai', padding: 'x'.repeat(70_000) })).status === 413);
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

// 5. The agent's call is cancelled (Esc): the decision stays open, the view keeps working
{
  const ac = new AbortController();
  const s = start({ signal: ac.signal });
  const info = await s.ready;
  ac.abort();
  const { outcome } = await s.run;
  check('cancelled call -> away (detached), not settled', outcome.status === 'away' && outcome.reason === 'detached', JSON.stringify(outcome));
  const st = (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json;
  check('still pending, shown as agent away', st.status === 'pending' && st.agentAway === true && st.agentWaiting === false);
  check('a record setting that is not true or false -> 400', (await post(info, 'submit', { optionId: 'jotai', record: 'no' })).status === 400);
  const click = await post(info, 'submit', { optionId: 'jotai', rationale: '   ', record: false });
  check('click after the cancel still records the choice, and says the agent is not listening', click.status === 200 && click.json?.agentListening === false, click.text);
  const w = await waitDecision(info.id);
  check('wait_decision then returns the choice at once', w.ok && w.outcome.status === 'decided' && w.outcome.via === 'view');
  check('a blank reason counts as none', w.ok && w.outcome.rationale === undefined);
  const off = recordInstructions(w.decision, w.outcome);
  check('the record turned off: the agent is told not to write one', w.outcome.record === false && off.startsWith('NO DECISION RECORD') && !off.includes('RECORD THE DECISION'), off);
}
{
  const ac = new AbortController();
  ac.abort();
  const { outcome, decision } = await start({ signal: ac.signal }).run;
  check('already-cancelled signal returns at once, decision open', outcome.status === 'away' && !decision.outcome);
}

// 6. Progress: the URL first, then heartbeats
{
  const s = start({ heartbeatMs: 40, timeoutMs: 300 });
  const info = await s.ready;
  await s.run;
  check('first progress message contains the URL', s.progress[0]?.includes(info.url) === true, s.progress[0]);
  check('heartbeats were sent while waiting', s.progress.length >= 3, `${s.progress.length} messages`);
}

// 6b. The agent gets the link before it waits, to write it in its chat; and again whenever the view is paused
{
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/index.js', import.meta.url))], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, REASONBOARD_NO_OPEN: '1', REASONBOARD_WAIT_SLICE_MS: '200' } });
  const replies = new Map();
  let buf = '';
  child.stdout.on('data', (b) => {
    buf += b;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const m = JSON.parse(buf.slice(0, i));
      replies.get(m.id)?.(m);
    }
  });
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  let id = 0;
  const rpc = (method, params) => new Promise((resolve) => (replies.set(++id, resolve), send({ id, method, params })));
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result.content[0].text;
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
  send({ method: 'notifications/initialized' });
  const opened = await call('request_decision', { ...payload, projectRoot: process.cwd() });
  const link = opened.match(/^Decision view: (http:\/\/127\.0\.0\.1:\d+\/d\/([a-f0-9]{16})\?t=\S+)$/m);
  check('request_decision returns the link to write in the chat, then says to wait', !!link && opened.includes('call wait_decision'), opened);
  check('the link opens the page, as often as needed', link && (await fetch(link[1])).status === 200 && (await fetch(link[1])).status === 200);
  const waited = await call('wait_decision', { decisionId: link?.[2] });
  check('the next wait does not ask to write it again, but the paused line has it', waited.startsWith('Still waiting') && waited.includes(link?.[1]), waited);
  child.kill();
}

// 7. A throwing progress callback must not break the decision
{
  let ready;
  const readyP = new Promise((r) => (ready = r));
  const run = runDecision(payload, { timeoutMs: 100, progress: () => { throw new Error('boom'); }, onReady: ready });
  await readyP;
  check('progress that throws does not break the wait', (await run).outcome.status === 'timeout');
}

// 8. Short waits: "still waiting" after a slice, then the agent calls again
const presence = (info, tab, focused) => http('GET', `/api/decisions/${info.id}?ping`, { token: info.token, headers: { 'x-reasonboard-presence': `${tab}:${focused ? 1 : 0}` } });
{
  const s = start({ sliceMs: 120, openMs: 10_000 });
  const info = await s.ready;
  const { outcome } = await s.run;
  check('a wait ends after the slice with "waiting"', outcome.status === 'waiting', JSON.stringify(outcome));
  check('the page still shows the agent waiting right after', (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json?.agentWaiting === true);
  const again = waitDecision(info.id, { sliceMs: 5_000, openMs: 10_000 });
  await new Promise((r) => setTimeout(r, 30));
  await post(info, 'submit', { optionId: 'jotai' });
  const r = await again;
  check('wait_decision gets the click', r.ok && r.outcome.status === 'decided');
  check('wait_decision on an unknown id -> error', !(await waitDecision('0'.repeat(16))).ok);
}

// 9. Presence: leaving the view ends the wait; never looking at it too
{
  const s = start({ sliceMs: 10_000, graceMs: 150, openMs: 10_000 });
  const info = await s.ready;
  check('presence ping -> 200', (await presence(info, 'tabAAAAAAAA', true)).status === 200);
  await presence(info, 'tabBBBBBBBB', false); // a second tab in the background
  await new Promise((r) => setTimeout(r, 250));
  check('still waiting while one page has the focus', !(await Promise.race([s.run.then(() => true), new Promise((r) => setTimeout(() => r(false), 10))])));
  const left = Date.now();
  await presence(info, 'tabAAAAAAAA', false);
  const { outcome } = await s.run;
  const took = Date.now() - left;
  check('leaving the view ends the wait with away (left)', outcome.status === 'away' && outcome.reason === 'left', JSON.stringify(outcome));
  check('...after the grace period, not before', took >= 140 && took < 1500, `${took} ms`);
  let st = (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json;
  check('page shows the agent away', st.agentAway === true && st.agentWaiting === false && st.status === 'pending');
  const q = await http('POST', `/api/decisions/${info.id}/messages`, { token: info.token, headers: JSON_CT, body: JSON.stringify({ topic: 'Q', text: 'asked while away' }) });
  st = (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json;
  check('a question asked while away queues', q.status === 200 && st.threads[0].state === 'queued');
  const w = await waitDecision(info.id, { graceMs: 150, openMs: 10_000 });
  check('wait_decision ("continue") delivers it at once', w.ok && w.outcome.status === 'question' && w.outcome.questions[0].text === 'asked while away');
  const remind = await waitDecision(info.id, { graceMs: 150, openMs: 10_000 });
  check('wait_decision with an unanswered question -> reminder, no wait', remind.ok && remind.outcome.status === 'question' && remind.outcome.reminder === true);
  await post(info, 'stop', {});
}
{
  // the default: no away period, so leaving the view never ends the wait; only the slice does
  const s = start({ sliceMs: 400, graceMs: 0, openMs: 10_000 });
  const info = await s.ready;
  await presence(info, 'tabEEEEEEEE', true);
  await presence(info, 'tabEEEEEEEE', false);
  const { outcome } = await s.run;
  check('away period off: leaving the view keeps the wait to the end of the slice', outcome.status === 'waiting', JSON.stringify(outcome));
  await post(info, 'stop', {});
}
{
  const s = start({ sliceMs: 10_000, graceMs: 100, openMs: 150 });
  await s.ready;
  const { outcome } = await s.run;
  check('nobody looks at the view -> away (not-opened) after the open grace', outcome.status === 'away' && outcome.reason === 'not-opened', JSON.stringify(outcome));
}
{
  const s = start({ sliceMs: 10_000, graceMs: 100, openMs: 200 });
  const info = await s.ready;
  await presence(info, 'tabCCCCCCCC', false); // opened behind another window: not "left" yet
  await new Promise((r) => setTimeout(r, 120));
  check('a page that was never focused does not count as leaving', !(await Promise.race([s.run.then(() => true), new Promise((r) => setTimeout(() => r(false), 10))])));
  const { outcome } = await s.run;
  check('...it ends as not-opened instead', outcome.status === 'away' && outcome.reason === 'not-opened');
  await post(info, 'stop', {});
}
{
  const s = start({ sliceMs: 10_000, graceMs: 100, openMs: 10_000 });
  const info = await s.ready;
  check('bad presence header is ignored', (await http('GET', `/api/decisions/${info.id}?ping`, { token: info.token, headers: { 'x-reasonboard-presence': 'x:1' } })).status === 200);
  check('presence without token -> 404', (await http('GET', `/api/decisions/${info.id}?ping`, { headers: { 'x-reasonboard-presence': 'tabDDDDDDDD:1' } })).status === 404);
  await presence(info, 'tabDDDDDDDD', true);
  const click = await post(info, 'submit', { optionId: 'stay-zustand' });
  check('a click while the agent waits says it is listening', click.json?.agentListening === true);
  await s.run;
}

// 10. The developer answers in the chat: close_decision
{
  const s = start({ sliceMs: 10_000, graceMs: 100, openMs: 100 });
  const info = await s.ready;
  await s.run; // away
  const bad = closeDecision({ decisionId: info.id, optionId: 'redux', developerWords: 'redux' });
  check('close with an unknown option -> error listing the ids', !bad.ok && bad.error.includes('jotai'));
  const r = closeDecision({ decisionId: info.id, optionId: 'jotai', developerWords: 'go with jotai. yes, close it', rationale: ' atoms ' });
  check('close from chat -> decided via chat', r.ok && !r.already && r.outcome.status === 'decided' && r.outcome.via === 'chat' && r.outcome.optionId === 'jotai' && r.outcome.rationale === 'atoms' && r.outcome.developerWords === 'go with jotai. yes, close it');
  const st = (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json;
  check('the page sees it closed in the chat, with the option', st.status === 'decided' && st.closedVia === 'chat' && st.decidedOptionId === 'jotai');
  check('a click afterwards -> 409', (await post(info, 'submit', { optionId: 'stay-zustand' })).status === 409);
  const twice = closeDecision({ decisionId: info.id, declined: true, developerWords: 'no' });
  check('closing again returns the first outcome (already)', twice.ok && twice.already && twice.outcome.status === 'decided');
  check('close on an unknown id -> error', !closeDecision({ decisionId: '0'.repeat(16), declined: true, developerWords: 'x' }).ok);
}
{
  const s = start({ sliceMs: 10_000, graceMs: 100, openMs: 100 });
  const info = await s.ready;
  await s.run;
  const r = closeDecision({ decisionId: info.id, declined: true, developerWords: 'not now' });
  check('declined in chat -> cancelled via chat', r.ok && r.outcome.status === 'cancelled' && r.outcome.via === 'chat');
}
{
  // the developer clicks in the view while the agent is away, then answers in chat too: the click wins
  const s = start({ sliceMs: 10_000, graceMs: 100, openMs: 100 });
  const info = await s.ready;
  await s.run;
  await post(info, 'submit', { optionId: 'stay-zustand' });
  const r = closeDecision({ decisionId: info.id, optionId: 'jotai', developerWords: 'jotai' });
  check('close after a click in the view -> the click, marked already', r.ok && r.already && r.outcome.optionId === 'stay-zustand' && r.outcome.via === 'view');
}
{
  const { CloseDecision } = await import('../dist/schema.js');
  const base = { decisionId: 'a'.repeat(16), developerWords: 'yes' };
  check('close schema: optionId alone ok', CloseDecision.safeParse({ ...base, optionId: 'jotai' }).success);
  check('close schema: declined alone ok', CloseDecision.safeParse({ ...base, declined: true }).success);
  check('close schema: both -> rejected', !CloseDecision.safeParse({ ...base, optionId: 'jotai', declined: true }).success);
  check('close schema: neither -> rejected', !CloseDecision.safeParse(base).success);
  check('close schema: no developer words -> rejected', !CloseDecision.safeParse({ decisionId: base.decisionId, optionId: 'jotai' }).success);
}

// 11. The agent's next call doesn't come: its client may be asking for permission
{
  const state = async (info) => (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const s = start({ sliceMs: 60, openMs: 10_000 });
  const info = await s.ready;
  await s.run; // "still waiting"
  let st = await state(info);
  check('right after "still waiting" nothing is wrong yet', st.agentWaiting && !st.agentAway && !st.agentSilent);
  await sleep(450);
  st = await state(info);
  check('no call after "still waiting" -> away and silent', st.agentAway === true && st.agentSilent === true && st.agentWaiting === false);

  await http('POST', `/api/decisions/${info.id}/messages`, { token: info.token, headers: JSON_CT, body: JSON.stringify({ topic: 'Q', text: 'asked while silent' }) });
  const late = await waitDecision(info.id, { openMs: 10_000 }); // the developer approved the call
  st = await state(info);
  check('the late call gets the question, and the page stops saying the agent is away', late.ok && late.outcome.status === 'question' && !st.agentAway && !st.agentSilent);
  await sleep(450);
  st = await state(info);
  check('no answer for long -> silent, but still working (not away)', st.agentSilent === true && st.agentAway === false);

  const answered = continueDecision({ decisionId: info.id, answers: [{ threadId: late.outcome.questions[0].threadId, answer: 'Because.' }] }, { sliceMs: 5_000, openMs: 10_000 });
  await sleep(450);
  st = await state(info);
  check('the answer arrives -> waiting again, no longer silent', st.agentWaiting === true && st.agentSilent === false);
  await post(info, 'stop', {});
  await answered;
}
{
  // Esc is not silence: the agent was told to stop waiting
  const ac = new AbortController();
  const s = start({ signal: ac.signal });
  const info = await s.ready;
  ac.abort();
  await s.run;
  await new Promise((r) => setTimeout(r, 450));
  const st = (await http('GET', `/api/decisions/${info.id}`, { token: info.token })).json;
  check('after Esc: away, never silent', st.agentAway === true && st.agentSilent === false);
  await post(info, 'stop', {});
}

await stopServer();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
