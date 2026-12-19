// arqui deep-dive page: /d/<decisionId>/options/<optionId>
// One tab per option. The page asks the agent for the deep dive on load, waits while it is
// prepared, then renders it graphically. Confirming stays on the decision page: "Select this
// option" selects it there (BroadcastChannel between same-origin tabs).
// SECURITY: all data was written by an LLM: text nodes only, never HTML, never style attributes.
import { $, h, api, decisionId, LEVEL, badge, fit, showBanner, setWorkspace, enhanceRefs, wireEditorPicker, watchPresence } from './shared.js';
import { renderBlock } from './blocks.js';
import { createPanel } from './panel.js';
import { enableExport } from './export.js';

const optionId = decodeURIComponent(location.pathname.split('/')[4] ?? '');
const POLL_MS = 2000;
const state = { snap: null, version: -1, closed: false, requested: false, rendered: null, timers: [] };
let panel; // the discussion panel (ui/panel.js): the same topics as the decision page

boot();

async function boot() {
  let data;
  try {
    const r = await api();
    if (r.status === 404) return closed('expired');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch (e) {
    return showBanner('err', 'Could not load this deep dive.', String(e.message ?? e));
  }
  $('select-btn').addEventListener('click', selectHere);
  setWorkspace(data.workspace);
  wireEditorPicker($('editor-select'));
  panel = createPanel({ bar: $('dive-bar'), refresh: poll, onClosed: closed, examples: diveExamples });
  apply(data);
  if (state.closed) return;
  await requestDive();
  state.timers.push(setInterval(poll, POLL_MS));
  watchPresence(poll); // this page counts as "in the view" too
}

// Ask the agent for this deep dive (idempotent on the server: reloading the tab is harmless).
async function requestDive() {
  const has = state.snap.dives?.some((x) => x.optionId === optionId);
  if (has || state.requested) return;
  state.requested = true;
  const r = await api('/dives', { method: 'POST', body: JSON.stringify({ optionId }) });
  if (r.status === 409) return closed((await r.json().catch(() => ({}))).status);
  if (r.status === 404) return closed('expired');
  await poll();
}

let failures = 0;
async function poll() {
  if (state.closed) return;
  try {
    const r = await api(`?v=${state.version}`);
    if (r.status === 404) return closed('expired');
    const data = await r.json();
    failures = 0;
    if (!data.unchanged) apply(data);
  } catch {
    // one failure can be transient; three in a row means the MCP process (and its server) is gone
    if (++failures >= 3) closed('gone'); // the MCP process (and its server) is gone
  }
}

function apply(data) {
  state.snap = data;
  state.version = data.version;
  setWorkspace(data.workspace);
  const req = data.request;
  const idx = req.options.findIndex((o) => o.id === optionId);
  const opt = req.options[idx];
  if (!opt) return showBanner('err', 'This option does not exist in the decision.', 'It may have been opened from an old link.');

  // header: always available, straight from the decision
  document.title = `${opt.name} · deep dive · arqui`;
  $('eyebrow').textContent = `Deep dive · option ${idx + 1} of ${req.options.length}`;
  $('title').textContent = opt.name;
  $('decision-title').textContent = req.title;
  $('summary').textContent = opt.summary;
  $('dive-option').textContent = opt.name;
  const fitPct = fit(opt, req.criteria);
  $('badges').replaceChildren(
    badge('Effort', opt.effort, LEVEL.effort),
    badge('Risk', opt.risk, LEVEL.risk),
    badge('Reversibility', opt.reversibility, LEVEL.reversibility),
    fitPct == null ? null : h('div', { class: 'badge lv-fit' }, h('dt', {}, 'Weighted fit'), h('dd', {}, `${fitPct}%`))
  );
  $('dive-bar').hidden = false;
  panel?.update(data);

  const dive = (data.dives ?? []).find((x) => x.optionId === optionId);
  if (dive?.status === 'ready') {
    $('preparing').hidden = true;
    // re-render only when the dive changed: a re-render resets open tabs and file views
    if (state.rendered !== dive.readyAt) renderDive(dive.data);
    state.rendered = dive.readyAt;
    const updatedLater = data.revisions?.some((r) => r.updated.includes(optionId) && r.at > dive.readyAt);
    if (updatedLater && !state.closed)
      showBanner('warn', 'This option changed after the deep dive was prepared.', 'The agent updated it during the discussion; some details below may be out of date.');
  } else {
    renderPreparing(dive, data);
  }
  renderStatus(dive, data);
  if (data.status !== 'pending') closed(data.status);
}

// ---------- waiting for the agent ----------
function renderPreparing(dive, data) {
  const box = $('preparing');
  const text =
    data.status !== 'pending'
      ? 'The decision closed before this deep dive was ready.'
      : !dive || dive.status === 'queued'
        ? data.agentWaiting
          ? 'Sending the request to the agent…'
          : data.agentAway
            ? 'Queued: the agent isn’t waiting on this page right now. Write to it in your terminal (even “continue”) and it starts on this.'
            : 'Queued: the agent starts on it as soon as it finishes its current task.'
        : 'The agent is reading your code to prepare this deep dive. This usually takes a minute or two.';
  box.replaceChildren(
    h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    h('p', {}, text),
    h('ul', { class: 'skeleton', 'aria-hidden': 'true' }, h('li'), h('li'), h('li'))
  );
  box.hidden = false;
}

function renderStatus(dive, data) {
  const el = $('timer');
  if (data.status !== 'pending') return void (el.textContent = '');
  if (data.agentAway && dive?.status !== 'ready') {
    el.className = 'timer away';
    el.textContent = 'Agent paused · write to it in your terminal';
    return;
  }
  el.className = dive?.status === 'ready' ? 'timer' : 'timer busy';
  el.textContent = dive?.status === 'ready' ? 'Deep dive ready' : 'Agent is preparing…';
}

// ---------- the deep dive ----------
// The agent built this page for this option: sections of blocks, most important first, each block
// with its data inline. Another option of the same decision may get a different page.
function renderDive(d) {
  $('benefits').replaceChildren(...d.benefits.map((b) => h('li', {}, b)));
  $('benefits-block').hidden = false;

  const rendered = (d.sections ?? [])
    .map((sec, i) => {
      const items = sec.blocks
        .map((b) => {
          const body = renderBlock(b);
          return body ? h('div', { class: `dblock k-${b.kind}` }, b.title ? h('h3', { class: 'dblock-h' }, b.title) : null, body) : null;
        })
        .filter(Boolean);
      if (!items.length) return null;
      const id = `s${i + 1}`;
      return { id, title: sec.title, el: section(id, sec.title, h('div', { class: `dgrid n${items.length}` }, items), i === 0) };
    })
    .filter(Boolean);

  $('toc').replaceChildren(h('ul', {}, rendered.map((x) => h('li', {}, h('a', { href: `#${x.id}` }, x.title)))));
  $('toc').hidden = rendered.length < 2;
  $('content').replaceChildren(...rendered.map((x) => x.el));
  enhanceRefs($('main'));
  enableExport($('content'));
}

function section(id, title, body, lead) {
  return h(
    'section',
    { class: `block dsec${lead ? ' lead' : ''}`, id, 'aria-labelledby': `${id}-h` },
    h('header', { class: 'block-head' }, h('h2', { id: `${id}-h` }, title)),
    body
  );
}


// ---------- discussion ----------
// The same topics as on the decision page; here the example questions are about this option.
function diveExamples(req) {
  const opt = req.options.find((o) => o.id === optionId);
  if (!opt) return [];
  const other = req.options.find((o) => o.id !== optionId);
  return [
    { topic: `Hardest part of ${opt.name}`.slice(0, 80), msg: `What is the hardest part of “${opt.name}” in our code?` },
    other && { topic: `${opt.name} vs ${other.name}`.slice(0, 80), msg: `How does “${opt.name}” compare with “${other.name}” for us?` },
    { topic: `More on ${opt.name}`.slice(0, 80), msg: `What does this deep dive of “${opt.name}” leave out?` },
  ].filter(Boolean);
}

// ---------- select in the decision tab ----------
function selectHere() {
  if (state.closed) return;
  if ('BroadcastChannel' in window) new BroadcastChannel(`arqui-${decisionId}`).postMessage({ type: 'select', optionId });
  $('select-btn').textContent = 'Selected ✓';
  $('dive-hint').textContent = 'Selected on the decision page. Switch to that tab to confirm.';
  try {
    window.opener?.focus();
  } catch {
    /* browsers may refuse to switch tabs: the hint explains */
  }
}

// ---------- end states ----------
const CLOSED = {
  decided: ['The decision has been made.', 'This deep dive stays readable.'],
  cancelled: ['The decision was dismissed.', 'No option was recorded.'],
  stopped: ['The task was stopped.', 'The agent was told to stop working on it.'],
  timeout: ['The agent stopped waiting.', 'It timed out before a choice was made.'],
  expired: ['This deep dive is no longer available.', 'It expired, or the agent session that opened it has ended.'],
  gone: ['arqui has stopped.', 'The agent session that opened this page ended, so nothing more can be sent from here. If you still need to decide, tell the agent in its chat.'],
};
function closed(status) {
  if (state.closed) return;
  state.closed = true;
  state.timers.forEach(clearInterval);
  panel?.close(); // the discussion stays readable, but read-only
  $('select-btn').disabled = true;
  $('timer').textContent = '';
  let [title, detail] = CLOSED[status] ?? CLOSED.expired;
  if (state.snap?.closedVia === 'chat' && status === 'decided') {
    const name = state.snap.request.options.find((o) => o.id === state.snap.decidedOptionId)?.name ?? state.snap.decidedOptionId;
    [title, detail] = [`Decided in the terminal: ${name}`, 'You answered the agent in its chat. This deep dive stays readable.'];
  } else if (state.snap?.closedVia === 'chat' && status === 'cancelled') {
    [title, detail] = ['Dismissed in the terminal.', 'No option was recorded.'];
  }
  showBanner(status === 'decided' ? 'ok' : 'warn', title, detail);
  if (!state.snap) $('title').textContent = 'Deep dive unavailable';
}
