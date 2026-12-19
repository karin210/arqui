// arqui decision view.
import { $, h, s, api, pageUrl, decisionId, markdown, LEVEL, badge, fit, diagram, showBanner, setWorkspace, enhanceRefs, wireEditorPicker, watchPresence } from './shared.js';
import { renderBlock } from './blocks.js';
import { createPanel } from './panel.js';
import { enableExport } from './export.js';
// SECURITY: every string in the request was written by an LLM that read arbitrary code.
// It is rendered with text nodes / textContent ONLY. Never innerHTML, never style attributes
// (the CSP forbids inline styles; use classes or the CSSOM).

// ---------- state ----------
const POLL_MS = 2000;
const state = {
  // from the server snapshot
  req: null,
  version: -1,
  status: 'pending',
  agentWaiting: false,
  agentAway: false, // the agent stopped waiting: the developer left the view (it answers in its chat now)
  closedVia: null, // 'view' | 'chat': where the decision was made or dismissed
  decidedOptionId: null,
  deadline: null,
  threads: [],
  revisions: [],
  dives: [],
  questionsAsked: 0,
  maxQuestions: 12,
  maxTopics: 8,
  // local UI state
  selected: null, // option id
  view: null, // topology tab key
  showDropped: true, // draw connections that exist today but not in the option
  zoom: null, // architecture diagram: null = fit the width, else a scale of its natural size
  overviewTabs: new Map(), // overview block key -> the tab shown (an option id or "today")
  overviewDraws: [], // per-option overview blocks: { keys, draw(key) }, to follow the selection
  diagramTitle: null, // the overview section title the agent gave the diagram
  closed: false,
  timers: [],
  sending: false,
};
let panel; // the discussion panel (ui/panel.js), shared with the deep-dive pages

// ---------- boot ----------
boot();

async function boot() {
  let data;
  try {
    const r = await api();
    if (r.status === 404) return showClosed('expired');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch (e) {
    return showBanner('err', 'Could not load this decision.', String(e.message ?? e));
  }
  $('show-dropped').addEventListener('change', (e) => {
    state.showDropped = e.target.checked;
    renderTopologyTabs();
  });
  wireZoom();
  panel = createPanel({ bar: $('bar'), refresh, onClosed: showClosed, examples: homeExamples });
  listenToDiveTabs();
  setWorkspace(data.workspace);
  wireEditorPicker($('editor-select'));
  try {
    applySnapshot(data);
  } catch (e) {
    console.error(e);
    return showBanner(
      'err',
      'This page could not be displayed.',
      'The page and the running arqui server may be different versions. Restart the server (in Claude Code: /mcp, reconnect arqui) and ask again. ' +
        `Details: ${e.message ?? e}`
    );
  }
  if (state.closed) return;
  wireBar();
  wireStop();
  wireKeys();
  state.timers.push(setInterval(renderStatus, 1000));
  startPolling();
  watchPresence(() => refresh().catch(() => {})); // leaving the view frees the agent for the chat
}

/** Apply a server snapshot; only the parts that changed are re-rendered. */
function applySnapshot(data) {
  const first = state.req === null;
  setWorkspace(data.workspace);
  const revisions = data.revisions ?? [];
  const requestChanged = first || revisions.length !== state.revisions.length;
  Object.assign(state, {
    version: data.version ?? 0,
    status: data.status ?? 'pending',
    agentWaiting: data.agentWaiting ?? true,
    agentAway: !!data.agentAway,
    closedVia: data.closedVia ?? null,
    decidedOptionId: data.decidedOptionId ?? null,
    deadline: data.deadline ?? null,
    threads: data.threads ?? [],
    revisions,
    dives: data.dives ?? [],
    questionsAsked: data.questionsAsked ?? 0,
    maxQuestions: data.maxQuestions ?? 12,
    maxTopics: data.maxTopics ?? 8,
    req: data.request,
  });
  if (first) renderIntro();
  if (requestChanged) renderDecision();
  panel.update(data);
  // project references -> editor links (only real files / defined symbols are linked)
  for (const id of ['context', 'rec', 'preface', 'options', 'overview']) enhanceRefs($(id));
  renderDiveStatus();
  renderStatus();
  if (data.status !== 'pending' && !state.closed) showClosed(data.status);
}

function renderIntro() {
  const req = state.req;
  document.title = `${req.title} · arqui`;
  $('title').textContent = req.title;
  $('context').replaceChildren(...markdown(req.context));
  collapseContext();
  $('bar').hidden = false;
}

// Everything the agent can revise during the discussion.
function renderDecision() {
  renderRecommendation();
  renderOptions();
  renderOverview();
  renderMatrix();
  renderTopologyTabs();
  applySelection();
  enableExport($('main'));
}

// Long context would push the options below the fold: collapse it behind a toggle.
function collapseContext() {
  const ctx = $('context');
  const btn = $('ctx-toggle');
  if (ctx.scrollHeight <= 320) return;
  ctx.classList.add('collapsed');
  btn.hidden = false;
  btn.textContent = 'Show full context';
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', () => {
    const collapsed = ctx.classList.toggle('collapsed');
    btn.textContent = collapsed ? 'Show full context' : 'Show less';
    btn.setAttribute('aria-expanded', String(!collapsed));
  });
}

// ---------- recommendation ----------
function renderRecommendation() {
  const rec = state.req.recommendation;
  const box = $('rec');
  if (!rec) return void (box.hidden = true);
  const opt = optionById(rec.optionId);
  box.replaceChildren(
    h(
      'header',
      { class: 'rec-head' },
      s('svg', { viewBox: '0 0 24 24', width: '20', height: '20', 'aria-hidden': 'true', class: 'rec-icon' }, s('path', { d: 'M12 2.5l2.6 6.1 6.6.6-5 4.4 1.5 6.5L12 16.7l-5.7 3.4 1.5-6.5-5-4.4 6.6-.6z' })),
      h('div', {}, h('h2', { id: 'rec-h', class: 'rec-label' }, 'Agent recommendation'), h('p', { class: 'rec-choice' }, opt?.name ?? rec.optionId))
    ),
    h('p', { class: 'rec-body' }, rec.rationale)
  );
  box.hidden = false;
}

// ---------- option cards ----------
// Each card is an <article> with a real radio input: the native radio group gives keyboard
// navigation (arrow keys) and screen-reader semantics for free.

function renderOptions() {
  const { options, recommendation } = state.req;
  $('maxkey').textContent = String(Math.min(options.length, 9));
  $('options').replaceChildren(
    ...options.map((o, i) => {
      const fitPct = fit(o, state.req.criteria);
      const inputId = `opt-${o.id}`;
      const input = h('input', { type: 'radio', name: 'option', id: inputId, value: o.id, class: 'card-radio', onchange: () => select(o.id) });
      return h(
        'article',
        {
          class: 'card',
          'data-id': o.id,
          'aria-labelledby': `${inputId}-name`,
          // clicking anywhere on the card selects it (the label and input handle themselves)
          onclick: (e) => {
            if (state.closed || e.target.closest('input, label, button, a')) return;
            input.checked = true;
            select(o.id);
            input.focus();
          },
        },
        h(
          'header',
          { class: 'card-top' },
          input,
          h('h3', { id: `${inputId}-name` }, h('label', { for: inputId }, o.name)),
          revisionTag(o),
          recommendation?.optionId === o.id ? h('span', { class: 'tag-rec' }, 'Recommended') : null,
          i < 9 ? h('kbd', { class: 'card-key', title: `Press ${i + 1} to select` }, String(i + 1)) : null
        ),
        h('p', { class: 'summary' }, o.summary),
        h(
          'dl',
          { class: 'badges' },
          badge('Effort', o.effort, LEVEL.effort),
          badge('Risk', o.risk, LEVEL.risk),
          badge('Reversibility', o.reversibility, LEVEL.reversibility)
        ),
        fitPct == null
          ? null
          : h(
              'p',
              { class: 'fit', title: 'Weighted score across the comparison criteria' },
              h('label', { for: `${inputId}-fit` }, 'Weighted fit'),
              h('meter', { id: `${inputId}-fit`, class: 'fit-meter', min: '0', max: '100', value: String(fitPct) }, `${fitPct}%`),
              h('span', { class: 'fit-val', 'aria-hidden': 'true' }, `${fitPct}%`)
            ),
        h(
          'div',
          { class: 'pc' },
          h('section', { class: 'pros', 'aria-label': 'Pros' }, h('h4', {}, 'Pros'), h('ul', {}, o.pros.map((p) => h('li', {}, p)))),
          h('section', { class: 'cons', 'aria-label': 'Cons' }, h('h4', {}, 'Cons'), h('ul', {}, o.cons.map((c) => h('li', {}, c))))
        ),
        h(
          'footer',
          { class: 'card-foot' },
          h('span', { class: 'dive-status', 'data-dive-status': o.id }),
          h(
            'a',
            {
              class: 'btn-dive',
              href: pageUrl(o.id),
              // one named tab per option: clicking again brings that tab back instead of opening a duplicate
              target: `arqui-dive-${decisionId}-${o.id}`,
              title: 'Open a deep dive of this option in its own tab',
            },
            'Dive into',
            h('span', { 'aria-hidden': 'true' }, ' →')
          )
        )
      );
    })
  );
  renderDiveStatus();
}

// "Preparing…" / "Ready" next to each card's Dive into link.
function renderDiveStatus() {
  const LABEL = { queued: 'Deep dive queued', preparing: 'Preparing deep dive…', ready: 'Deep dive ready' };
  for (const el of document.querySelectorAll('[data-dive-status]')) {
    const dive = state.dives.find((x) => x.optionId === el.dataset.diveStatus);
    el.textContent = dive ? LABEL[dive.status] : '';
    el.className = `dive-status${dive ? ` is-${dive.status}` : ''}`;
  }
}


function select(id) {
  if (state.closed || !optionById(id)) return;
  state.selected = id;
  applySelection();
  if (optionById(id).topology) showView(id);
  else renderTopologyTabs(); // refresh the "selected" dot on tabs
  for (const x of state.overviewDraws) if (x.keys.includes(id)) x.draw(id); // per-option blocks follow the choice
}

// Re-apply the selection to freshly rendered cards/matrix (after a revision, too).
function applySelection() {
  const id = state.selected && optionById(state.selected) ? state.selected : null;
  state.selected = id;
  for (const card of document.querySelectorAll('.card')) {
    const on = card.dataset.id === id;
    card.classList.toggle('is-selected', on);
    const input = card.querySelector('.card-radio');
    input.checked = on;
    input.disabled = state.closed;
  }
  for (const cell of document.querySelectorAll('[data-col]')) cell.classList.toggle('col-sel', cell.dataset.col === id);
  const opt = optionById(id);
  $('choice').textContent = opt ? opt.name : 'Select an option above';
  $('choice').classList.toggle('choice-none', !opt);
  if (!state.sending) $('confirm').disabled = !opt || state.closed;
}

// "New" / "Updated" when the agent changed an option during the discussion.
function revisionTag(o) {
  for (let i = state.revisions.length - 1; i >= 0; i--) {
    const r = state.revisions[i];
    const kind = r.added.includes(o.id) ? 'New' : r.updated.includes(o.id) ? 'Updated' : null;
    if (!kind) continue;
    const topics = r.threadIds.map((id) => state.threads.find((t) => t.id === id)?.topic).filter(Boolean);
    return h(
      'span',
      { class: `tag-rev tag-${kind.toLowerCase()}`, title: topics.length ? `Changed after your question: ${topics.join(', ')}` : 'Changed by the agent during the discussion' },
      kind
    );
  }
  return null;
}

// ---------- comparison matrix ----------

function renderMatrix() {
  const { criteria, options } = state.req;
  const block = $('matrix-block');
  if (!criteria.length || !options.some((o) => o.scores.length)) return void (block.hidden = true);

  const head = h(
    'thead',
    {},
    h('tr', {}, h('th', { scope: 'col' }, 'Criterion'), h('th', { scope: 'col' }, 'Weight'), options.map((o) => h('th', { scope: 'col', 'data-col': o.id }, o.name)))
  );
  const body = h(
    'tbody',
    {},
    criteria.map((c) => {
      const scores = options.map((o) => o.scores.find((x) => x.criterionId === c.id));
      const best = Math.max(...scores.map((x) => x?.score ?? 0));
      return h(
        'tr',
        {},
        h('th', { scope: 'row' }, c.name, c.description ? h('span', { class: 'crit-desc' }, c.description) : null),
        h('td', {}, h('span', { class: 'weight', role: 'img', title: `Importance ${c.weight} of 5`, 'aria-label': `Importance ${c.weight} of 5` }, '●'.repeat(c.weight) + '○'.repeat(5 - c.weight))),
        options.map((o, i) => {
          const sc = scores[i];
          if (!sc) return h('td', { 'data-col': o.id }, h('span', { class: 'na' }, '–'));
          return h(
            'td',
            { 'data-col': o.id, class: sc.score === best && best > 0 ? 'best' : null },
            h('span', { class: `score s${sc.score}`, title: `${sc.score} of 5` }, String(sc.score)),
            sc.note ? h('span', { class: 'note' }, sc.note) : null
          );
        })
      );
    })
  );
  const fits = options.map((o) => fit(o, state.req.criteria));
  const bestFit = Math.max(...fits.map((f) => f ?? -1));
  const foot = h(
    'tfoot',
    {},
    h(
      'tr',
      {},
      h('th', { scope: 'row' }, 'Weighted fit'),
      h('td', {}),
      options.map((o, i) => h('td', { 'data-col': o.id, class: fits[i] === bestFit ? 'best' : null }, fits[i] == null ? '–' : `${fits[i]}%`))
    )
  );
  $('matrix').replaceChildren(h('caption', { class: 'visually-hidden' }, 'Scores from 1 to 5 per criterion for each option, and the weighted fit'), head, body, foot);
  block.hidden = false;
}

// ---------- overview ----------
// Below the option cards, the agent composes sections that compare THESE options, from the same
// blocks as the deep dives. A block shows one thing for all options, or one per option as tabs.
// The criteria matrix and the diagram are built-ins it can place; the ones it doesn't come last.
// Sections with placement "before" (what applies whatever is chosen) go above the cards, in #preface.
function renderOverview() {
  const builtin = { comparison: $('matrix-block'), diagram: $('topo-block') };
  const placed = [];
  const before = [];
  state.overviewDraws = [];
  state.diagramTitle = null;
  $('matrix-h').textContent = 'Comparison';
  const nodes = (state.req.overview ?? []).map((sec, i) => {
    const node = overviewSection(sec, i, builtin, placed);
    if (node && sec.placement === 'before') return void before.push(node);
    return node;
  });
  const rest = Object.keys(builtin).filter((k) => !placed.includes(k)).map((k) => builtin[k]);
  $('preface').replaceChildren(...before);
  $('overview').replaceChildren(...nodes.filter(Boolean), ...rest);
}

// One overview section: a built-in moved into place (it is alone in its section), or the agent's blocks.
function overviewSection(sec, i, builtin, placed) {
  const only = sec.blocks.length === 1 ? sec.blocks[0] : null;
  if (only && builtin[only.kind]) {
    placed.push(only.kind);
    if (only.kind === 'comparison') $('matrix-h').textContent = sec.title;
    else state.diagramTitle = sec.title;
    return builtin[only.kind];
  }
  const items = sec.blocks
    .map((b, j) => {
      const body = b.perOption ? perOptionBlock(b, `${i}.${j}`) : renderBlock(b, b.data);
      return body ? h('div', { class: `dblock k-${b.kind}` }, b.title ? h('h3', { class: 'dblock-h' }, b.title) : null, body) : null;
    })
    .filter(Boolean);
  if (!items.length) return null;
  const id = `ov${i + 1}`;
  return h(
    'section',
    { class: 'block dsec', id, 'aria-labelledby': `${id}-h` },
    h('header', { class: 'block-head' }, h('h2', { id: `${id}-h` }, sec.title)),
    h('div', { class: `dgrid n${items.length}` }, items)
  );
}

// One block per option (and maybe "today"), as tabs. Follows the selected option.
function perOptionBlock(b, key) {
  const names = new Map(state.req.options.map((o) => [o.id, o.name]));
  const keys = ['today', ...state.req.options.map((o) => o.id)].filter((k) => b.perOption[k] !== undefined);
  if (!keys.length) return null;
  const wrap = h('div', { class: 'tabbed' });
  const draw = (sel) => {
    state.overviewTabs.set(key, sel);
    const tabs = h(
      'nav',
      { class: 'tabs', role: 'tablist', 'aria-label': b.title ?? 'Options' },
      keys.map((k) =>
        h(
          'button',
          { type: 'button', class: 'tab', role: 'tab', 'aria-selected': String(k === sel), title: k === 'today' ? 'Today' : names.get(k), onclick: () => draw(k) },
          k === state.selected ? h('span', { class: 'tab-sel', 'aria-label': 'your choice' }) : null,
          k === 'today' ? 'Today' : names.get(k)
        )
      )
    );
    wrap.replaceChildren(tabs, h('div', { class: 'tab-body', role: 'tabpanel' }, renderBlock(b, b.perOption[sel])));
  };
  const remembered = state.overviewTabs.get(key);
  draw(keys.includes(remembered) ? remembered : keys.includes(state.selected) ? state.selected : keys.find((k) => k !== 'today') ?? keys[0]);
  state.overviewDraws.push({ keys, draw });
  return wrap;
}

// ---------- topology ----------
function topologyViews() {
  const req = state.req;
  const views = [];
  if (req.currentTopology) views.push({ key: '__today', label: 'Today', topo: req.currentTopology, isToday: true });
  for (const o of req.options) if (o.topology) views.push({ key: o.id, label: o.name, topo: o.topology });
  return views;
}

function renderTopologyTabs() {
  const views = topologyViews();
  const block = $('topo-block');
  $('topo-h').textContent = state.req.topologyTitle || state.diagramTitle || 'Architecture';
  if (!views.length) return void (block.hidden = true);
  if (!state.view || !views.some((v) => v.key === state.view)) {
    state.view = (views.find((v) => !v.isToday) ?? views[0]).key;
  }
  $('topo-tabs').replaceChildren(
    ...views.map((v) =>
      h(
        'button',
        {
          type: 'button',
          class: 'tab',
          role: 'tab',
          'aria-selected': String(v.key === state.view),
          title: v.label,
          'aria-controls': 'topo',
          onclick: () => showView(v.key),
        },
        v.key === state.selected ? h('span', { class: 'tab-sel', 'aria-label': 'your choice' }) : null,
        v.label
      )
    )
  );
  const view = views.find((v) => v.key === state.view);
  const base = view.isToday ? null : state.req.currentTopology ?? null;
  const { svg, diff } = diagram(view.topo, base, !!view.isToday, view.label, { showDropped: state.showDropped });
  const fig = $('topo');
  const { scrollLeft, scrollTop } = fig;
  fig.replaceChildren(h('figcaption', { class: 'topo-diff' }, view.isToday ? 'As it is today' : `${view.label}, ${diff}`), svg);
  block.hidden = false;
  applyZoom();
  fig.scrollLeft = scrollLeft; // re-renders (polls, selection) keep the zoomed-in spot
  fig.scrollTop = scrollTop;
}

function showView(key) {
  state.view = key;
  renderTopologyTabs();
}

// ---------- diagram zoom ----------
// Fit (the default) lets CSS shrink the diagram to the figure's width. Zoomed, the svg gets
// its natural size times state.zoom and the figure scrolls: drag, scrollbars or arrow keys pan.
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;

const topoSvg = () => $('topo').querySelector('svg.diagram');
const naturalWidth = (svg) => Number(svg.getAttribute('viewBox').split(' ')[2]);
const naturalHeight = (svg) => Number(svg.getAttribute('viewBox').split(' ')[3]);

function fitScale(svg) {
  const fig = $('topo');
  const cs = getComputedStyle(fig);
  const inner = fig.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  return Math.min(1, inner / naturalWidth(svg));
}

function applyZoom() {
  const svg = topoSvg();
  if (!svg) return;
  const fit = fitScale(svg);
  const zoomed = state.zoom != null && state.zoom > fit + 1e-3;
  const z = zoomed ? state.zoom : 1;
  svg.setAttribute('width', naturalWidth(svg) * z);
  svg.setAttribute('height', naturalHeight(svg) * z);
  svg.classList.toggle('zoomed', zoomed);
  $('topo').classList.toggle('is-zoomed', zoomed);
  const scale = zoomed ? state.zoom : fit;
  $('zoom-reset').textContent = `${Math.round(scale * 100)}%`;
  $('zoom-reset').disabled = !zoomed;
  $('zoom-out').disabled = !zoomed;
  $('zoom-in').disabled = scale >= ZOOM_MAX - 1e-3;
}

// Zoom to `next` (a scale of the natural size), keeping the diagram point under `anchor`
// (client coordinates; default: the middle of the visible part of the figure) in place.
function zoomTo(next, anchor) {
  const svg = topoSvg();
  if (!svg) return;
  const fig = $('topo');
  if (!anchor) {
    const r = fig.getBoundingClientRect();
    anchor = { x: (r.left + r.right) / 2, y: (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2 };
  }
  const before = svg.getBoundingClientRect();
  const old = before.width / naturalWidth(svg);
  const px = (anchor.x - before.left) / old;
  const py = (anchor.y - before.top) / old;
  state.zoom = next <= fitScale(svg) + 1e-3 ? null : Math.min(next, ZOOM_MAX);
  applyZoom();
  const after = svg.getBoundingClientRect();
  const scale = after.width / naturalWidth(svg);
  fig.scrollLeft += after.left + px * scale - anchor.x;
  fig.scrollTop += after.top + py * scale - anchor.y;
}

function zoomBy(factor, anchor) {
  const svg = topoSvg();
  if (!svg) return;
  const current = svg.getBoundingClientRect().width / naturalWidth(svg);
  zoomTo(current * factor, anchor);
}

function wireZoom() {
  const fig = $('topo');
  $('zoom-in').addEventListener('click', () => zoomBy(ZOOM_STEP));
  $('zoom-out').addEventListener('click', () => zoomBy(1 / ZOOM_STEP));
  $('zoom-reset').addEventListener('click', () => zoomTo(0));

  // Ctrl/Cmd + wheel, and trackpad pinch (which browsers send as ctrl + wheel), zoom at the pointer.
  fig.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || !topoSvg()) return;
      e.preventDefault();
      const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      zoomBy(Math.exp(-px * 0.002), { x: e.clientX, y: e.clientY });
    },
    { passive: false }
  );

  fig.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') zoomBy(ZOOM_STEP);
    else if (e.key === '-' || e.key === '_') zoomBy(1 / ZOOM_STEP);
    else if (e.key === '0') zoomTo(0);
    else return;
    e.preventDefault();
  });

  // Drag to pan while zoomed (mouse and pen; touch already scrolls natively).
  let drag = null;
  fig.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch' || !fig.classList.contains('is-zoomed')) return;
    e.preventDefault(); // no text selection while dragging
    fig.focus({ preventScroll: true });
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: fig.scrollLeft, top: fig.scrollTop };
    fig.setPointerCapture(e.pointerId);
    fig.classList.add('is-panning');
  });
  fig.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    fig.scrollLeft = drag.left - (e.clientX - drag.x);
    fig.scrollTop = drag.top - (e.clientY - drag.y);
  });
  const endDrag = () => {
    drag = null;
    fig.classList.remove('is-panning');
  };
  fig.addEventListener('pointerup', endDrag);
  fig.addEventListener('pointercancel', endDrag);

  // The fit scale shown in the label follows the figure's width.
  new ResizeObserver(() => applyZoom()).observe(fig);
}

// ---------- deep-dive tabs ----------
// Dive pages are separate tabs on the same origin: "Select this option" there arrives here.
function listenToDiveTabs() {
  if (!('BroadcastChannel' in window)) return;
  const channel = new BroadcastChannel(`arqui-${decisionId}`);
  channel.addEventListener('message', (e) => {
    if (e.data?.type !== 'select' || state.closed) return;
    select(e.data.optionId);
    const card = document.querySelector(`.card[data-id="${CSS.escape(e.data.optionId)}"]`);
    card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card?.classList.add('flash');
    setTimeout(() => card?.classList.remove('flash'), 1600);
  });
}

// ---------- decision bar ----------
function wireBar() {
  $('bar').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.selected) send('submit');
  });
  $('later').addEventListener('click', () => send('cancel'));
}

async function send(kind) {
  if (state.closed) return;
  setBusy(true);
  $('bar-error').hidden = true;
  const body = kind === 'submit' ? { optionId: state.selected, rationale: $('why').value } : {};
  try {
    const r = await api(`/${kind}`, { method: 'POST', body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return kind === 'submit' ? showDone(j.agentListening !== false) : showDismissed(j.agentListening !== false);
    if (r.status === 409) return showClosed(j.status);
    if (r.status === 404) return showClosed('expired');
    throw new Error(j.error ?? `HTTP ${r.status}`);
  } catch (e) {
    if (e instanceof TypeError) return showClosed('gone'); // fetch found no server: arqui has stopped
    setBusy(false);
    $('bar-error').textContent = `Could not send: ${e.message ?? e}. Try again.`;
    $('bar-error').hidden = false;
  }
}

function setBusy(busy) {
  $('confirm').disabled = busy || !state.selected;
  $('later').disabled = busy;
  $('confirm').textContent = busy ? 'Sending…' : 'Confirm decision';
}

// ---------- keyboard ----------
function wireKeys() {
  document.addEventListener('keydown', (e) => {
    if (state.closed || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement) return;
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= Math.min(9, state.req.options.length)) {
      const id = state.req.options[n - 1].id;
      select(id);
      document.querySelector(`.card[data-id="${CSS.escape(id)}"] .card-radio`)?.focus();
    }
  });
}

// ---------- status pill & polling ----------
const WAITING_TIP = 'The agent is waiting for your answer on this page. To talk to it in its chat first, press Esc there.';
function renderStatus() {
  const el = $('timer');
  if (state.closed) {
    el.textContent = '';
    return;
  }
  const researching = !state.agentWaiting && (state.threads.some((t) => t.state !== 'answered') || state.dives.some((x) => x.status !== 'ready'));
  el.title = '';
  if (state.agentAway) {
    el.className = 'timer away';
    el.textContent = 'Agent paused · write to it in your terminal';
    el.title = 'The agent stopped waiting on this page. Decide here or tell it in its chat; any message there (even “continue”) gets it back to this page.';
  } else if (researching) {
    el.className = 'timer busy';
    el.textContent = 'Agent is answering…';
  } else if (state.agentWaiting && state.deadline) {
    const left = state.deadline - Date.now();
    const m = Math.max(0, Math.floor(left / 60000));
    const sec = Math.max(0, Math.floor((left % 60000) / 1000));
    el.className = left < 60000 ? 'timer warn' : 'timer';
    el.textContent = `Agent waiting · ${m}:${String(sec).padStart(2, '0')} left`;
    el.title = WAITING_TIP;
  } else if (state.agentWaiting) {
    el.className = 'timer';
    el.textContent = 'Agent waiting for you';
    el.title = WAITING_TIP;
  } else {
    el.className = 'timer';
    el.textContent = 'Agent is working…';
  }
}

async function refresh() {
  const r = await api(`?v=${state.version}`);
  if (r.status === 404) return showClosed('expired');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  if (!data.unchanged && data.version !== state.version) applySnapshot(data);
}

function startPolling() {
  let failures = 0;
  state.timers.push(
    setInterval(async () => {
      if (state.closed) return;
      try {
        await refresh();
        failures = 0;
      } catch {
        if (++failures >= 3) showClosed('gone'); // the MCP process (and its server) is gone
      }
    }, POLL_MS)
  );
}

// ---------- discussion panel ----------
// The panel itself is ui/panel.js. On the decision page, example questions are about the options.
function homeExamples(req) {
  const opts = req.options;
  return [
    opts[1] && { topic: `Impact of ${opts[1].name}`, msg: `What exactly would change in our code if we chose “${opts[1].name}”?` },
    opts[0] && { topic: `Risks of ${opts[0].name}`, msg: `What risks of “${opts[0].name}” are not listed yet?` },
    { topic: 'Alternatives', msg: 'Is there an alternative we are missing?' },
  ].filter(Boolean);
}

// ---------- stop task ----------
// Two clicks (no browser dialog): the first arms the button for a few seconds, the second stops.
function wireStop() {
  const btn = $('stop-btn');
  let armTimer;
  const disarm = () => {
    clearTimeout(armTimer);
    btn.classList.remove('armed');
    $('stop-label').textContent = 'Stop task';
  };
  btn.hidden = false;
  btn.addEventListener('click', async () => {
    if (state.closed) return;
    if (!btn.classList.contains('armed')) {
      btn.classList.add('armed');
      $('stop-label').textContent = 'Click again to stop';
      armTimer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    btn.disabled = true;
    $('stop-label').textContent = 'Stopping…';
    try {
      const r = await api('/stop', { method: 'POST', body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return showStopped();
      if (r.status === 409) return showClosed(j.status);
      if (r.status === 404) return showClosed('expired');
      throw new Error(j.error ?? `HTTP ${r.status}`);
    } catch (e) {
      if (e instanceof TypeError) return showClosed('gone'); // fetch found no server: arqui has stopped
      btn.disabled = false;
      $('stop-label').textContent = 'Stop task';
      showBanner('err', 'Could not stop the task.', String(e.message ?? e));
    }
  });
}

function showStopped() {
  close('Stopped');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  showBanner('warn', 'Task stopped.', 'The agent was told to stop working on this task and end its turn. You can close this tab.');
}

// ---------- end states ----------
// `eyebrow`: what the label above the title says now ("Decision needed" while open).
function close(eyebrow = 'Closed') {
  state.closed = true;
  document.body.classList.add('closed');
  state.timers.forEach(clearInterval);
  $('bar').hidden = true;
  $('stop-btn').hidden = true;
  $('timer').textContent = '';
  document.querySelector('.eyebrow').textContent = eyebrow;
  applySelection(); // disables the radio inputs
  panel?.close(); // the discussion stays readable, but read-only
}

// After the developer sends their decision from this page: the answer appears where they clicked, in
// place of the decision bar, rather than in a banner at the top they would have to scroll to.
function receipt(kind, title, detail) {
  close(kind === 'ok' ? 'Decided' : 'No decision');
  $('bar').querySelector('.bar-inner').hidden = true;
  const box = $('bar-done');
  box.className = `bar-done ${kind}`;
  box.replaceChildren(
    h('span', { class: 'bar-done-icon', 'aria-hidden': 'true' }, kind === 'ok' ? '✓' : '–'),
    h('div', { class: 'bar-done-text' }, h('p', { class: 'bar-done-title' }, title), h('p', { class: 'bar-done-detail' }, detail))
  );
  box.hidden = false;
  $('bar').hidden = false;
  box.focus({ preventScroll: true });
}

// `listening`: the agent was waiting for this click. If not (after Esc, say), it learns of it when
// the developer next writes in its chat.
const NOT_LISTENING = 'The agent isn’t waiting on this page right now: write to it in your terminal (even “continue”) and it picks this up.';

function showDone(listening = true) {
  const name = optionById(state.selected)?.name ?? state.selected;
  if (listening) receipt('ok', `The agent got your decision: ${name}`, 'It’s carrying on in your terminal. You can close this tab.');
  else receipt('ok', `Decision saved: ${name}`, NOT_LISTENING);
}

function showDismissed(listening = true) {
  receipt('warn', 'No option chosen.', listening ? 'The agent knows, and will ask you in your terminal how to go on. You can close this tab.' : NOT_LISTENING);
}

const CLOSED = {
  decided: ['This decision was already made.', 'Possibly from another tab. The agent has the answer.'],
  cancelled: ['This decision was dismissed.', 'No option was recorded.'],
  stopped: ['This task was stopped.', 'The agent was told to stop working on it.'],
  timeout: ['The agent stopped waiting.', 'It timed out before a choice was made. Ask it again to reopen the decision.'],
  expired: ['This decision is no longer available.', 'It expired, or the agent session that opened it has ended.'],
  gone: ['arqui has stopped.', 'The agent session that opened this page ended, so nothing more can be sent from here. If you still need to decide, tell the agent in its chat.'],
};
function showClosed(status) {
  close(status === 'decided' ? 'Decided' : 'Closed');
  window.scrollTo({ top: 0, behavior: 'smooth' }); // the banner is at the top
  let [title, detail] = CLOSED[status] ?? CLOSED.expired;
  if (state.closedVia === 'chat' && status === 'decided') {
    const opt = optionById(state.decidedOptionId);
    state.selected = opt ? opt.id : null;
    applySelection(); // show which option it was
    [title, detail] = [`Decided in the terminal: ${opt?.name ?? state.decidedOptionId}`, 'You answered the agent in its chat, and it closed this view. You can close this tab.'];
  } else if (state.closedVia === 'chat' && status === 'cancelled') {
    [title, detail] = ['Dismissed in the terminal.', 'You told the agent in its chat not to choose any option. You can close this tab.'];
  }
  showBanner(status === 'decided' ? 'ok' : 'warn', title, detail);
  if (!state.req) $('title').textContent = 'Decision unavailable';
}


function optionById(id) {
  return state.req?.options.find((o) => o.id === id);
}
