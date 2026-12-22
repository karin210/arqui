// reasonBoard deep-dive page: /d/<decisionId>/options/<optionId>
// One tab per option. The page asks the agent for the deep dive on load, waits while it is
// prepared, then renders it graphically. The decision bar at the bottom is the decision page's own
// (ui/decision-bar.js): the developer can choose and confirm (or stop the task) from here, and
// the choice follows them between tabs.
// SECURITY: all data was written by an LLM: text nodes only, never HTML, never style attributes.
import { $, h, api, LEVEL, badge, fit, prosCons, weightDots, scoreChip, showBanner, showConnection, showAway, queuedHint, WAITING_TIP, setWorkspace, enhanceRefs, wireEditorPicker, watchPresence } from './shared.js';
import { tr } from './i18n.js';
import { renderBlock } from './blocks.js';
import { createPanel } from './panel.js';
import { createDecisionBar } from './decision-bar.js';
import { enableExport } from './export.js';

const optionId = decodeURIComponent(location.pathname.split('/')[4] ?? '');
const POLL_MS = 2000;
// `shown`: the section titles drawn so far: a later part of the deep dive only adds the sections after them.
// `complete`: the page was whole before (not a part): sections that come later were asked for, and are marked New.
const state = { snap: null, version: -1, closed: false, requested: false, rendered: null, prior: '', shown: [], complete: false, timers: [] };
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
    return showBanner('err', tr('error.load.dive'), String(e.message ?? e));
  }
  setWorkspace(data.workspace);
  wireEditorPicker($('editor-select'));
  bar = createDecisionBar({ onSent: () => stop('decided'), onStopped: () => stop('stopped'), onClosed: closed });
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
  if (!opt) return showBanner('err', tr('dive.missing'), tr('dive.missing.detail'));

  // header: always available, straight from the decision
  document.title = tr('page.dive.tab', { option: opt.name });
  $('eyebrow').textContent = tr('dive.eyebrow', { n: idx + 1, total: req.options.length });
  $('title').textContent = opt.name;
  $('decision-title').textContent = req.title;
  $('summary').textContent = opt.summary;
  const fitPct = fit(opt, req.criteria);
  $('badges').replaceChildren(
    badge(tr('badge.effort'), opt.effort, LEVEL.effort),
    badge(tr('badge.risk'), opt.risk, LEVEL.risk),
    badge(tr('badge.reversibility'), opt.reversibility, LEVEL.reversibility),
    fitPct == null ? null : h('div', { class: 'badge lv-fit' }, h('dt', {}, tr('card.fit')), h('dd', {}, `${fitPct}%`))
  );
  renderPrior(opt, req.criteria);
  bar.setOptions(req.options);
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
      showBanner('warn', tr('dive.outdated'), tr('dive.outdated.detail'));
  } else {
    $('dive-more').hidden = true;
    renderPreparing(dive, data);
  }
  renderStatus(dive, data);
  if (data.status !== 'pending') closed(data.status);
}

// ---------- from previous reasoning ----------
// What the decision already says about this option, drawn by the page itself: there is something to read before the
// agent's first section. It takes none of the agent's blocks, and the agent is told not to repeat it (src/blocks.ts).
function renderPrior(opt, criteria) {
  const key = JSON.stringify([opt.pros, opt.cons, opt.scores, criteria]);
  if (state.prior === key) return; // only when it changed: a redraw would drop a text selection
  state.prior = key;
  const scored = criteria.map((c) => [c, opt.scores.find((x) => x.criterionId === c.id)]).filter(([, sc]) => sc);
  const scores = h(
    'section',
    { class: 'prior-scores', 'aria-label': tr('dive.prior.scores') },
    h('h4', {}, tr('dive.prior.scores')),
    h(
      'ul',
      {},
      scored.map(([c, sc]) => h('li', {}, scoreChip(sc.score), h('div', {}, h('span', { class: 'prior-crit' }, c.name), ' ', weightDots(c.weight), sc.note ? h('span', { class: 'note' }, sc.note) : null)))
    )
  );
  $('prior-body').replaceChildren(h('div', { class: 'pc' }, prosCons(opt)), ...(scored.length ? [scores] : []));
  $('prior').hidden = false;
  enhanceRefs($('prior-body'));
  enableExport($('main'));
}

// ---------- waiting for the agent ----------
function renderPreparing(dive, data) {
  const box = $('preparing');
  const text =
    data.status !== 'pending'
      ? tr('dive.wait.closed')
      : !dive || dive.status === 'queued'
        ? data.agentWaiting
          ? tr('dive.wait.sending')
          : data.agentAway
            ? queuedHint(data.agentSilent)
            : tr('dive.wait.queued')
        : tr('dive.wait.reading');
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
  else if (dive?.status === 'partial') showConnection('busy', tr('conn.writing'), '', slow);
  else if (dive?.status !== 'ready') showConnection('busy', tr('conn.preparing'), '', slow);
  else if (data.agentWaiting) showConnection('waiting', tr('conn.waiting'), WAITING_TIP);
  else showConnection('busy', tr('conn.working'), '', slow);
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
    if (continues && state.complete) el.querySelector('h2').append(' ', h('span', { class: 'tag-rev tag-new', title: tr('card.added') }, tr('card.new')));
    $('content').append(el);
    step = appear([el], step);
    step = appear(items, step);
  });
  state.shown = titles;

  const drawn = [...$('content').querySelectorAll(':scope > section')];
  $('toc').replaceChildren(h('ul', {}, drawn.map((el) => h('li', {}, h('a', { href: `#${el.id}` }, el.dataset.title)))));
  $('toc').hidden = drawn.length < 2;
  enhanceRefs($('main'));
  enableExport($('main'));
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
    { topic: tr('example.hardest.topic', { option: opt.name }).slice(0, 80), msg: tr('example.hardest', { option: opt.name }) },
    other && { topic: tr('example.versus.topic', { option: opt.name, other: other.name }).slice(0, 80), msg: tr('example.versus', { option: opt.name, other: other.name }) },
    { topic: tr('example.more.topic', { option: opt.name }).slice(0, 80), msg: tr('example.more', { option: opt.name }) },
  ].filter(Boolean);
}

// ---------- end states ----------
const CLOSED = ['decided', 'cancelled', 'stopped', 'timeout', 'expired', 'gone']; // closed.* in ui/locales
// The page stops: no more polling, the discussion read-only, nothing left to choose.
function stop(how = 'closed') {
  state.closed = true;
  state.timers.forEach(clearInterval);
  panel?.close(); // the discussion stays readable, but read-only
  showConnection('done', tr('conn.closed', { state: tr(`ended.${how}`) }));
}

function closed(status) {
  if (state.closed) return;
  stop(status === 'decided' ? 'decided' : 'closed');
  bar?.close();
  const why = CLOSED.includes(status) ? status : 'expired';
  let [title, detail] = [tr(`closed.${why}.title`), tr(why === 'decided' ? 'closed.dive.readable' : `closed.${why}`)];
  if (status === 'decided' && state.snap?.decidedOptionId) {
    const name = state.snap.request.options.find((o) => o.id === state.snap.decidedOptionId)?.name ?? state.snap.decidedOptionId;
    if (state.snap.closedVia === 'chat') [title, detail] = [tr('closed.decided.chat.title', { option: name }), tr('closed.dive.readable')];
    else [title, detail] = [tr('closed.decided.option', { option: name }), tr('closed.dive.readable')];
  }
  showBanner(status === 'decided' ? 'ok' : 'warn', title, detail);
  if (!state.snap) $('title').textContent = tr('page.dive.unavailable');
}
