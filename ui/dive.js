// arqui deep-dive page: /d/<decisionId>/options/<optionId>
// One tab per option. The page asks the agent for the deep dive on load, waits while it is
// prepared, then renders it graphically. The decision bar at the bottom is the decision page's own
// (ui/decision-bar.js): the developer can choose and confirm from here, and the choice follows them
// between tabs. "Choose this option" picks the one this page is about.
// SECURITY: all data was written by an LLM: text nodes only, never HTML, never style attributes.
import { $, h, api, LEVEL, badge, fit, showBanner, showConnection, showAway, queuedHint, WAITING_TIP, setWorkspace, enhanceRefs, wireEditorPicker, watchPresence } from './shared.js';
import { renderBlock } from './blocks.js';
import { createPanel } from './panel.js';
import { createDecisionBar } from './decision-bar.js';
import { enableExport } from './export.js';

const optionId = decodeURIComponent(location.pathname.split('/')[4] ?? '');
const POLL_MS = 2000;
// `shown`: the section titles drawn so far: a later part of the deep dive only adds the sections after them.
// `complete`: the page was whole before (not a part): sections that come later were asked for, and are marked New.
const state = { snap: null, version: -1, closed: false, requested: false, rendered: null, shown: [], complete: false, timers: [] };
let panel; // the discussion panel (ui/panel.js): the same topics as the decision page
let bar; // the decision bar (ui/decision-bar.js): the same as on the decision page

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
  setWorkspace(data.workspace);
  wireEditorPicker($('editor-select'));
  bar = createDecisionBar({ onSelect: renderChoose, onSent: (kind) => stop(kind === 'decided' ? 'Decided' : 'No decision'), onClosed: closed });
  $('choose-btn').addEventListener('click', () => {
    bar.select(optionId);
    renderChoose();
  });
  panel = createPanel({ bar: bar.el, refresh: poll, onClosed: closed, examples: diveExamples });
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
  const fitPct = fit(opt, req.criteria);
  $('badges').replaceChildren(
    badge('Effort', opt.effort, LEVEL.effort),
    badge('Risk', opt.risk, LEVEL.risk),
    badge('Reversibility', opt.reversibility, LEVEL.reversibility),
    fitPct == null ? null : h('div', { class: 'badge lv-fit' }, h('dt', {}, 'Weighted fit'), h('dd', {}, `${fitPct}%`))
  );
  bar.setOptions(req.options);
  renderChoose();
  panel?.update(data);

  const dive = (data.dives ?? []).find((x) => x.optionId === optionId);
  if (dive?.status === 'ready' || dive?.status === 'partial') {
    $('preparing').hidden = true;
    // draw only when the dive changed: a full redraw resets open tabs and file views (a part only adds sections)
    if (state.rendered !== dive.readyAt) renderDive(dive.data);
    state.rendered = dive.readyAt;
    state.complete = dive.status === 'ready';
    $('dive-more').hidden = dive.status !== 'partial' || data.status !== 'pending';
    const updatedLater = data.revisions?.some((r) => r.updated.includes(optionId) && r.at > dive.readyAt);
    if (updatedLater && !state.closed)
      showBanner('warn', 'This option changed after the deep dive was prepared.', 'The agent updated it during the discussion; some details below may be out of date.');
  } else {
    $('dive-more').hidden = true;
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
            ? queuedHint(data.agentSilent)
            : 'Queued: the agent starts on it as soon as it finishes its current task.'
        : 'The agent is reading your code to prepare this deep dive. This usually takes a minute or two.';
  box.replaceChildren(
    h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
    h('p', {}, text),
    h('ul', { class: 'skeleton', 'aria-hidden': 'true' }, h('li'), h('li'), h('li'))
  );
  box.hidden = false;
}

// The same pill as on the decision page (shared.js `showConnection`), about this page's deep dive.
function renderStatus(dive, data) {
  if (data.status !== 'pending') return; // closed() shows the final state
  const slow = data.agentSilent ? 'slow' : null;
  if (data.agentAway) showAway(data.agentSilent);
  else if (dive?.status === 'partial') showConnection('busy', 'Agent connected · writing the rest…', '', slow);
  else if (dive?.status !== 'ready') showConnection('busy', 'Agent connected · preparing this page…', '', slow);
  else if (data.agentWaiting) showConnection('waiting', 'Agent connected · waiting for you', WAITING_TIP);
  else showConnection('busy', 'Agent connected · working…', '', slow);
}

// ---------- the deep dive ----------
// The agent built this page for this option: sections of blocks, most important first, each block
// with its data inline. Another option of the same decision may get a different page.
// The agent may send the page in parts: when the sections drawn so far are still its first ones, only
// the new sections are drawn after them (open tabs and file views stay as they are). Whatever is new
// fades in, block by block.
function renderDive(d) {
  const sections = d.sections ?? [];
  const titles = sections.map((s) => s.title);
  const continues = state.shown.length > 0 && state.shown.length <= titles.length && state.shown.every((t, i) => t === titles[i]);
  const from = continues ? state.shown.length : 0;
  if (!continues) $('content').replaceChildren();

  const benefits = d.benefits.map((b) => h('li', {}, b));
  if (!continues || $('benefits').textContent !== d.benefits.join('')) {
    $('benefits').replaceChildren(...benefits);
    appear(benefits);
  }
  $('benefits-block').hidden = !d.benefits.length;

  let step = 0;
  sections.slice(from).forEach((sec, k) => {
    const i = from + k;
    const items = sec.blocks
      .map((b) => {
        const body = renderBlock(b);
        return body ? h('div', { class: `dblock k-${b.kind}` }, b.title ? h('h3', { class: 'dblock-h' }, b.title) : null, body) : null;
      })
      .filter(Boolean);
    if (!items.length) return;
    const id = `s${i + 1}`;
    const el = section(id, sec.title, h('div', { class: `dgrid n${items.length}` }, items), i === 0);
    el.dataset.title = sec.title;
    // added to a page that was already whole: the developer asked for it in the discussion
    if (continues && state.complete) el.querySelector('h2').append(' ', h('span', { class: 'tag-rev tag-new', title: 'Added by the agent during the discussion' }, 'New'));
    $('content').append(el);
    step = appear([el], step);
    step = appear(items, step);
  });
  state.shown = titles;

  const drawn = [...$('content').querySelectorAll(':scope > section')];
  $('toc').replaceChildren(h('ul', {}, drawn.map((el) => h('li', {}, h('a', { href: `#${el.id}` }, el.dataset.title)))));
  $('toc').hidden = drawn.length < 2;
  enhanceRefs($('main'));
  enableExport($('content'));
}

// Fade elements in one after another (`step` continues a sequence). The delay goes through the CSSOM (the CSP).
function appear(els, step = 0) {
  for (const el of els) {
    el.classList.add('appear');
    el.style.setProperty('--i', String(Math.min(step++, 12)));
    el.addEventListener('animationend', () => el.classList.remove('appear'), { once: true });
  }
  return step;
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

// ---------- choosing this option ----------
// The bar's choice is shared by every page of the decision; this button picks the option of this page.
function renderChoose() {
  const btn = $('choose-btn');
  const chosen = bar?.selected === optionId;
  btn.textContent = chosen ? 'Your choice ✓' : 'Choose this option';
  btn.classList.toggle('is-chosen', chosen);
  btn.disabled = state.closed;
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
// The page stops: no more polling, the discussion read-only, nothing left to choose.
function stop(label = 'Closed') {
  state.closed = true;
  state.timers.forEach(clearInterval);
  panel?.close(); // the discussion stays readable, but read-only
  showConnection('done', `${label} · you can close this tab`);
  renderChoose();
}

function closed(status) {
  if (state.closed) return;
  stop(status === 'decided' ? 'Decided' : 'Closed');
  bar?.close();
  let [title, detail] = CLOSED[status] ?? CLOSED.expired;
  if (status === 'decided' && state.snap?.decidedOptionId) {
    const name = state.snap.request.options.find((o) => o.id === state.snap.decidedOptionId)?.name ?? state.snap.decidedOptionId;
    if (state.snap.closedVia === 'chat') [title, detail] = [`Decided in the terminal: ${name}`, 'You answered the agent in its chat. This deep dive stays readable.'];
    else [title, detail] = [`Decided: ${name}`, 'You confirmed it on another page of this decision. This deep dive stays readable.'];
  } else if (state.snap?.closedVia === 'chat' && status === 'cancelled') {
    [title, detail] = ['Dismissed in the terminal.', 'No option was recorded.'];
  }
  showBanner(status === 'decided' ? 'ok' : 'warn', title, detail);
  if (!state.snap) $('title').textContent = 'Deep dive unavailable';
}
