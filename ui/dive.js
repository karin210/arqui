// arqui deep-dive page: /d/<decisionId>/options/<optionId>
// One tab per option. The page asks the agent for the deep dive on load, waits while it is
// prepared, then renders it graphically. Confirming stays on the decision page: "Select this
// option" selects it there (BroadcastChannel between same-origin tabs).
// SECURITY: all data was written by an LLM: text nodes only, never HTML, never style attributes.
import { $, h, s, api, decisionId, markdown, LEVEL, badge, fit, diagram, showBanner, setWorkspace, enhanceRefs, wireEditorPicker, loadRefs, refs, fileLink } from './shared.js';

const optionId = decodeURIComponent(location.pathname.split('/')[4] ?? '');
const POLL_MS = 2000;
const state = { snap: null, version: -1, closed: false, requested: false, rendered: null, timers: [] };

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
  apply(data);
  if (state.closed) return;
  await requestDive();
  state.timers.push(setInterval(poll, POLL_MS));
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
    if (++failures >= 3) closed('expired');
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

  const dive = (data.dives ?? []).find((x) => x.optionId === optionId);
  if (dive?.status === 'ready') {
    $('preparing').hidden = true;
    // re-render only when the dive or the layout changed: a re-render resets open tabs and file views
    const key = `${dive.readyAt}|${JSON.stringify(data.diveLayout)}`;
    if (state.rendered !== key) renderDive(dive.data, data.diveLayout);
    state.rendered = key;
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
  el.className = dive?.status === 'ready' ? 'timer' : 'timer busy';
  el.textContent = dive?.status === 'ready' ? 'Deep dive ready' : 'Agent is preparing…';
}

// ---------- the deep dive ----------
// The agent chose the layout once for the decision (sections of blocks, most important first);
// every option fills the same blocks, so the pages of different options compare. A block this
// option leaves out is skipped, and so is a section left empty.
const RENDER = {
  impact: impactBlock,
  metrics: metricsBlock,
  chart: chartBlock,
  graph: graphBlock,
  tree: treeBlock,
  sequence: sequenceBlock,
  entities: entitiesBlock,
  table: tableBlock,
  timeline: timelineBlock,
  risks: risksBlock,
  files: filesBlock,
  code: codeBlock,
  wireframes: wireframesBlock,
  steps: stepsBlock,
  areas: areasBlock,
  text: textBlock,
};

function renderDive(d, layout) {
  $('benefits').replaceChildren(...d.benefits.map((b) => h('li', {}, b)));
  $('benefits-block').hidden = false;

  const rendered = (layout?.sections ?? [])
    .map((sec, i) => {
      const items = sec.blocks
        .map((b) => {
          const data = d.blocks?.[b.id];
          const body = data == null ? null : RENDER[b.kind]?.(data, b);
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
}

function section(id, title, body, lead) {
  return h(
    'section',
    { class: `block dsec${lead ? ' lead' : ''}`, id, 'aria-labelledby': `${id}-h` },
    h('header', { class: 'block-head' }, h('h2', { id: `${id}-h` }, title)),
    body
  );
}

const MARK = { added: '+', modified: '~', removed: '−' };
const mark = (change) => (MARK[change] ? h('span', { class: `cmark ch-${change}`, 'aria-label': change, title: change }, MARK[change]) : null);
const fmtNum = (n) => (Math.abs(n) >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(Number(n.toFixed(2))));

// Impact: a diverging bar per dimension, -2 (worse) .. +2 (better). A table underneath.
function impactBlock(impact) {
  const sign = (n) => (n > 0 ? `+${n}` : String(n));
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'impact' },
      h('caption', { class: 'visually-hidden' }, 'Impact per dimension, from -2 (much worse) to +2 (much better) compared with today'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Dimension'), h('th', { scope: 'col' }, h('span', { class: 'axis-labels' }, h('span', {}, 'worse'), h('span', {}, 'better'))), h('th', { scope: 'col' }, 'Why'))),
      h(
        'tbody',
        {},
        impact.map((x) => {
          const bar = h('span', { class: `ibar ${x.score > 0 ? 'pos' : x.score < 0 ? 'neg' : 'zero'}` }, h('span', { class: 'ival' }, sign(x.score)));
          // width/offset via the CSSOM (allowed by the CSP): each point is a quarter of the track
          bar.style.width = x.score === 0 ? '0' : `${Math.abs(x.score) * 25}%`;
          if (x.score < 0) bar.style.right = '50%';
          else bar.style.left = '50%';
          return h('tr', {}, h('th', { scope: 'row' }, x.dimension), h('td', { class: 'itrack-cell' }, h('span', { class: 'itrack' }, bar)), h('td', { class: 'inote' }, x.note));
        })
      )
    )
  );
}

// Boxes and arrows: the shared graph renderer, with explicit changes on nodes and edges.
function graphBlock(g, b) {
  const { svg } = diagram({ nodes: g.nodes, edges: g.edges }, null, false, b.title ?? 'Diagram', { showDropped: true });
  return h('div', {}, h('figure', { class: 'topo' }, g.caption ? h('figcaption', { class: 'topo-diff' }, g.caption) : null, svg), changeLegend(g.nodes.concat(g.edges)));
}

// A few example screens, before and after, as low-fidelity wireframes.
function wireframesBlock(list) {
  return h(
    'div',
    { class: 'wire-examples' },
    h('p', { class: 'hint' }, `${list.length} example${list.length > 1 ? 's' : ''}, not every change`),
    h('div', { class: 'wire-grid' }, list.map((w) =>
      h(
        'figure',
        { class: 'wire-example' },
        h('figcaption', {}, h('strong', {}, w.screen), w.note ? h('span', { class: 'hint' }, ` · ${w.note}`) : null),
        h(
          'div',
          { class: 'wire-pair' },
          w.before ? phone(w.before, 'Today') : null,
          w.before ? h('span', { class: 'wire-arrow', 'aria-hidden': 'true' }, '→') : null,
          phone(w.after, 'With this option')
        )
      )
    ))
  );
}

function phone(screen, label) {
  return h(
    'div',
    { class: 'phone' },
    h('p', { class: 'phone-label' }, label),
    h(
      'ol',
      { class: 'phone-screen', 'aria-label': `${label} wireframe` },
      screen.blocks.map((b) =>
        h(
          'li',
          { class: `wb wb-${b.kind} ch-${b.change ?? 'unchanged'}`, title: `${b.kind}${b.change && b.change !== 'unchanged' ? ` (${b.change})` : ''}` },
          h('span', { class: 'wb-label' }, b.label),
          MARK[b.change] ? h('span', { class: 'wb-mark', 'aria-label': b.change }, MARK[b.change]) : null
        )
      )
    )
  );
}

// ---------- How the code would look: project tree before/after + complete files ----------
// Like a before/after tree of the repository: moved, moved and edited, new, edited, removed.
// Clicking a changed file shows its main changes next to today's code (read from disk by the
// server), or the whole file. Changed lines get a light tint (toggle), never diff markup.
const STATUS = {
  moved: { label: 'moved', cls: 'st-moved' },
  'moved-edited': { label: 'moved and edited', cls: 'st-moved-edited' },
  new: { label: 'new', cls: 'st-new' },
  edited: { label: 'edited', cls: 'st-edited' },
  removed: { label: 'removed', cls: 'st-removed' },
};
const FOCUS_ABOVE = 300; // bigger projects: show only the files that change

function filesBlock(changes) {
  const box = h('div', { class: 'files' });
  state.files = {
    changes,
    selected: (changes.find((c) => c.hunks) ?? changes.find((c) => c.status === 'new') ?? changes[0]).path,
    highlight: true,
    mode: 'main', // 'main' changes or 'whole' file
    tree: undefined, // undefined = loading, null = unavailable
    before: new Map(), // path -> { content } | { error }
  };
  drawFiles(box);
  Promise.all([loadTree(), loadRefs()]).then(() => drawFiles(box));
  return box;
}

async function loadTree() {
  try {
    const r = await api('/tree');
    state.files.tree = r.ok ? await r.json() : null;
  } catch {
    state.files.tree = null;
  }
}

function drawFiles(box) {
  const f = state.files;
  const counts = Object.keys(STATUS).map((k) => [k, f.changes.filter((c) => c.status === k).length]);
  const { before, after, mark, focus, total } = buildTrees(f.tree?.files ?? [], f.changes);
  const note =
    f.tree === undefined
      ? 'Loading the project tree…'
      : !f.tree?.files?.length
        ? 'The project tree is not available: showing only the files that change.'
        : focus
          ? `Showing only the files that change (the project has ${total} files).`
          : `${total} files today.`;
  box.replaceChildren(
    h('ul', { class: 'st-legend', 'aria-label': 'Changes by type' }, counts.map(([k, n]) => h('li', { class: STATUS[k].cls }, `${STATUS[k].label} (${n})`))),
    h('p', { class: 'hint' }, note, ' Click a highlighted file to see its changes.'),
    h(
      'div',
      { class: 'trees' },
      treePanel('Today', before, mark.before, `${before.length} files`),
      treePanel('With this option', after, mark.after, `${after.length} files`)
    ),
    h('div', { class: 'viewer' })
  );
  drawViewer(box.querySelector('.viewer'));
}

// Files before and after, with the status of each changed path on each side.
function buildTrees(projectFiles, changes) {
  const before = new Set(projectFiles);
  const mark = { before: new Map(), after: new Map() };
  for (const c of changes) {
    if (c.status === 'edited') {
      before.add(c.path);
      mark.before.set(c.path, { c, text: '[edited]' });
      mark.after.set(c.path, { c, text: '[edited]' });
    } else if (c.status === 'removed') {
      before.add(c.path);
      mark.before.set(c.path, { c, text: '[removed]' });
    } else if (c.status === 'new') {
      mark.after.set(c.path, { c, text: '[new]' });
    } else {
      before.add(c.from);
      const what = c.status === 'moved' ? 'moved' : 'moved and edited';
      mark.before.set(c.from, { c, text: `[${what} → ${c.path}]` });
      mark.after.set(c.path, { c, text: `[${what} ← ${c.from}]` });
    }
  }
  const after = new Set(before);
  for (const c of changes) {
    if (c.status === 'removed') after.delete(c.path);
    else if (c.status === 'new') after.add(c.path);
    else if (c.status === 'moved' || c.status === 'moved-edited') {
      after.delete(c.from);
      after.add(c.path);
    }
  }
  const total = before.size;
  const focus = total > FOCUS_ABOVE;
  const keep = (set, marks) => [...set].filter((p) => !focus || marks.has(p));
  return { before: keep(before, mark.before), after: keep(after, mark.after), mark, focus, total };
}

function treePanel(title, paths, marks, count) {
  return h(
    'figure',
    { class: 'tree-panel' },
    h('figcaption', {}, h('strong', {}, title), h('span', { class: 'hint' }, ` · ${count}`)),
    h('div', { class: 'tree-scroll' }, treeList(nest(paths), '', marks))
  );
}

function nest(paths) {
  const root = new Map();
  for (const p of paths) {
    let node = root;
    const parts = p.split('/');
    parts.forEach((part, i) => {
      if (i === parts.length - 1) node.set(part, null);
      else {
        if (!(node.get(part) instanceof Map)) node.set(part, new Map());
        node = node.get(part);
      }
    });
  }
  return root;
}

function treeList(node, prefix, marks) {
  const names = [...node.keys()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  return h(
    'ul',
    { class: 'tree' },
    names.map((name) => {
      const child = node.get(name);
      const full = prefix ? `${prefix}/${name}` : name;
      if (child instanceof Map) return h('li', { class: 'tdir' }, h('span', { class: 'tname' }, `${name}/`), treeList(child, full, marks));
      const m = marks.get(full);
      const open = refs.files?.has(full) ? fileLink(full, null, '↗', full) : null;
      open?.classList.add('tree-open');
      open?.setAttribute('aria-label', `Open ${full} in your editor`);
      if (!m) return h('li', { class: 'tfile' }, h('span', { class: 'tname' }, name), open);
      return h(
        'li',
        { class: `tfile ${STATUS[m.c.status].cls}` },
        h(
          'button',
          {
            type: 'button',
            class: 'tlink',
            'aria-pressed': String(state.files.selected === m.c.path),
            onclick: () => {
              state.files.selected = m.c.path;
              for (const b of document.querySelectorAll('.tlink')) b.setAttribute('aria-pressed', 'false');
              for (const b of document.querySelectorAll(`.tlink[data-path="${CSS.escape(m.c.path)}"]`)) b.setAttribute('aria-pressed', 'true');
              drawViewer(document.querySelector('.files .viewer'));
            },
            'data-path': m.c.path,
          },
          h('span', { class: 'tfname' }, name),
          h('span', { class: 'tmark' }, m.text)
        ),
        open
      );
    })
  );
}

// The selected file: its main changes (default) or the whole file. "Today" is always read from
// disk; the forecast is today's file with the agent's hunks spliced in, so unchanged lines are real.
async function drawViewer(el) {
  if (!el) return;
  const f = state.files;
  const c = f.changes.find((x) => x.path === f.selected);
  if (!c) return void el.replaceChildren();
  const beforePath = c.status === 'new' ? null : c.status === 'moved' || c.status === 'moved-edited' ? c.from : c.path;

  if (beforePath && !f.before.has(beforePath)) {
    el.replaceChildren(h('p', { class: 'hint' }, 'Loading the current file…'));
    try {
      const r = await api(`/file?path=${encodeURIComponent(beforePath)}`);
      const j = await r.json().catch(() => ({}));
      f.before.set(beforePath, r.ok ? { content: j.content } : { error: j.error ?? `HTTP ${r.status}` });
    } catch (e) {
      f.before.set(beforePath, { error: String(e.message ?? e) });
    }
    if (f.selected !== c.path) return; // the user clicked another file meanwhile
  }
  const before = beforePath ? f.before.get(beforePath) : null;
  const today = before?.content != null ? toLines(before.content) : null;
  const spliced = c.hunks && today ? applyHunks(today, c.hunks) : null;
  const usable = !!(c.hunks && spliced && !spliced.error);

  const head = h(
    'header',
    { class: 'viewer-head' },
    h('span', { class: `st-chip ${STATUS[c.status].cls}` }, STATUS[c.status].label),
    (() => {
      const label = h('code', {}, beforePath && beforePath !== c.path ? `${beforePath} → ${c.path}` : c.path);
      return beforePath && refs.files?.has(beforePath) ? fileLink(beforePath, c.hunks?.[0]?.startLine, label) : label;
    })(),
    c.hunks ? h('span', { class: 'hint' }, `${c.hunks.length} change${c.hunks.length > 1 ? 's' : ''}`) : null,
    c.note ? h('span', { class: 'hint' }, c.note) : null,
    h(
      'div',
      { class: 'viewer-tools' },
      usable
        ? h(
            'div',
            { class: 'mode', role: 'group', 'aria-label': 'View' },
            [
              ['main', 'Main changes'],
              ['whole', 'Whole file'],
            ].map(([m, label]) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'mode-btn',
                  'aria-pressed': String(f.mode === m),
                  onclick: () => {
                    f.mode = m;
                    drawViewer(el);
                  },
                },
                label
              )
            )
          )
        : null,
      h(
        'label',
        { class: 'hl-toggle' },
        h('input', {
          type: 'checkbox',
          checked: f.highlight,
          onchange: (e) => {
            f.highlight = e.target.checked;
            drawViewer(el);
          },
        }),
        ' Tint changes'
      )
    )
  );

  let body;
  if (c.hunks && !usable) {
    const why = !today ? `the current file is unavailable (${before?.error ?? 'unknown error'})` : spliced.error;
    body = [h('p', { class: 'viewer-warn', role: 'status' }, `Showing the agent's changes on their own: ${why}.`), ...c.hunks.map((hk, i) => hunkAlone(hk, i, c.path))];
  } else if (usable && f.mode === 'main') {
    body = mainChanges(today, spliced, c.path, beforePath);
  } else {
    body = [wholeFile(c, beforePath, before, today, spliced)];
  }
  el.replaceChildren(head, ...body);
}

const toLines = (s) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'));

// Splice the hunks into today's lines; remember where each change sits on both sides.
function applyHunks(today, hunks) {
  const after = [];
  const spans = [];
  let cursor = 0;
  for (const hk of hunks) {
    const s = hk.startLine - 1;
    const e = hk.endLine;
    if (s > today.length || e > today.length)
      return { error: `the change at lines ${hk.startLine}–${hk.endLine} is past the end of the file (${today.length} lines); the line numbers may be off` };
    after.push(...today.slice(cursor, s));
    const as = after.length;
    after.push(...toLines(hk.content));
    spans.push({ ts: s, te: e, as, ae: after.length, label: hk.label });
    cursor = e;
  }
  after.push(...today.slice(cursor));
  return { after, spans };
}

const CONTEXT = 3; // unchanged lines shown around each change

function mainChanges(today, { after, spans }, path, beforePath) {
  const out = [];
  const gap = (n) => (n > 0 ? h('p', { class: 'gap' }, `⋯ ${n} unchanged line${n > 1 ? 's' : ''}`) : null);
  // 0-based [a, b) ranges as people read them
  const range = (a, b, today) => (b === a ? (today ? `insert before line ${a + 1}` : 'removed') : b - a === 1 ? `line ${a + 1}` : `lines ${a + 1}–${b}`);
  let shownUntil = 0;
  spans.forEach((sp, i) => {
    const tFrom = Math.max(shownUntil, sp.ts - CONTEXT);
    const tTo = Math.min(today.length, sp.te + CONTEXT);
    const aFrom = Math.max(0, sp.as - (sp.ts - tFrom));
    const aTo = Math.min(after.length, sp.ae + (tTo - sp.te));
    out.push(gap(tFrom - shownUntil));
    out.push(
      h(
        'section',
        { class: 'hunk', 'aria-label': sp.label ?? `Change ${i + 1}` },
        h('header', { class: 'hunk-head' }, h('strong', {}, sp.label ?? `Change ${i + 1}`), h('span', { class: 'hint' }, `Today: ${range(sp.ts, sp.te, true)} · With this option: ${range(sp.as, sp.ae, false)}`)),
        h('div', { class: 'panes' }, codePane('Today', beforePath, excerpt(today, tFrom, tTo, sp.ts, sp.te), 'old'), codePane('With this option', path, excerpt(after, aFrom, aTo, sp.as, sp.ae), 'new'))
      )
    );
    shownUntil = tTo;
  });
  out.push(gap(today.length - shownUntil));
  return out.filter(Boolean);
}

// Lines [from, to) with their real numbers; [cs, ce) are the changed ones, the rest is context.
function excerpt(lines, from, to, cs, ce) {
  const rows = [];
  for (let i = from; i < to; i++) rows.push({ n: i + 1, text: lines[i], changed: i >= cs && i < ce, ctx: !(i >= cs && i < ce) });
  return rows;
}

function numbered(lines, ranges = []) {
  return lines.map((text, i) => ({ n: i + 1, text, changed: ranges.some(([a, b]) => i >= a && i < b) }));
}

function wholeFile(c, beforePath, before, today, spliced) {
  const todayPane = !beforePath
    ? codePane('Today', null, null, 'old')
    : !today
      ? codePane('Today', beforePath, null, 'old', before?.error)
      : codePane('Today', beforePath, numbered(today, (spliced?.spans ?? []).map((s) => [s.ts, s.te])), 'old');
  let afterPane;
  if (c.status === 'removed') afterPane = codePane('With this option', null, null, 'new');
  else if (c.status === 'new') afterPane = codePane('With this option · main part', c.path, numbered(toLines(c.content)), 'new');
  else if (c.status === 'moved') afterPane = codePane('With this option', c.path, today ? numbered(today) : null, 'new', before?.error);
  else afterPane = codePane('With this option', c.path, numbered(spliced.after, spliced.spans.map((s) => [s.as, s.ae])), 'new');
  return h('div', { class: 'panes' }, todayPane, afterPane);
}

function hunkAlone(hk, i, path) {
  return h(
    'section',
    { class: 'hunk' },
    h('header', { class: 'hunk-head' }, h('strong', {}, hk.label ?? `Change ${i + 1}`), h('span', { class: 'hint' }, `lines ${hk.startLine}–${hk.endLine} of today's file`)),
    codePane('With this option', path, toLines(hk.content).map((text, j) => ({ n: hk.startLine + j, text, changed: true })), 'new')
  );
}

function codePane(title, filePath, rows, side, error) {
  const head = h('figcaption', {}, h('strong', {}, title), filePath ? h('code', {}, filePath) : null);
  if (!filePath) {
    const msg = side === 'old' ? 'This file does not exist yet.' : 'This file is removed.';
    return h('figure', { class: 'code-pane empty' }, head, h('p', { class: 'pane-empty' }, msg));
  }
  if (!rows) return h('figure', { class: 'code-pane empty' }, head, h('p', { class: 'pane-empty' }, `Current version unavailable: ${error ?? 'unknown error'}.`));
  const tint = state.files.highlight;
  if (side === 'old' && refs.files?.has(filePath)) {
    const at = (rows.find((r) => r.changed) ?? rows[0])?.n;
    head.append(fileLink(filePath, at, '↗ Open', filePath));
  }
  return h(
    'figure',
    { class: 'code-pane' },
    head,
    h(
      'pre',
      { class: 'code-block', tabindex: '0', 'aria-label': `${title}: ${filePath}` },
      h(
        'code',
        {},
        rows.map((r) => h('span', { class: `cl${r.changed ? (tint ? ` cl-${side}` : '') : r.ctx ? ' ctx' : ''}`, 'data-n': String(r.n) }, `${r.text}\n`))
      )
    )
  );
}

// Ordered flows (user journeys, runbooks, procedures): one tab per flow, its steps in order.
function stepsBlock(list) {
  const wrap = h('div', { class: 'journeys' });
  let current = 0;
  const draw = () => {
    const j = list[current] ?? list[0];
    wrap.replaceChildren(
      h(
        'nav',
        { class: 'chips', role: 'tablist', 'aria-label': 'Flows' },
        list.map((x, i) =>
          h(
            'button',
            {
              type: 'button',
              class: 'chip',
              role: 'tab',
              'aria-selected': String(i === current),
              onclick: () => {
                current = i;
                draw();
              },
            },
            x.title
          )
        )
      ),
      h(
        'figure',
        { class: 'journey-fig', role: 'tabpanel' },
        j.summary ? h('figcaption', { class: 'topo-diff' }, j.summary) : null,
        h(
          'ol',
          { class: 'journey', 'aria-label': `${j.title} steps` },
          j.steps.map((st, i) => {
            const change = st.change ?? 'unchanged';
            return h(
              'li',
              { class: `jstep ch-${change} actor-${st.actor === 'user' ? 'user' : 'system'}` },
              h('span', { class: 'jnum', 'aria-hidden': 'true' }, String(i + 1)),
              st.actor ? h('span', { class: 'jactor' }, st.actor) : null,
              h(change === 'removed' ? 'del' : 'p', { class: 'jlabel' }, st.label),
              change !== 'unchanged' ? h('span', { class: `jchange ch-${change}` }, change) : null,
              st.note ? h('p', { class: 'jnote' }, st.note) : null
            );
          })
        )
      )
    );
  };
  draw();
  return h('div', {}, wrap, legend());
}

// The change legend, only when something in the block is marked.
function changeLegend(items) {
  return items.some((x) => x.change && x.change !== 'unchanged') ? legend() : null;
}

function legend() {
  return h(
    'ul',
    { class: 'legend', 'aria-label': 'Legend' },
    h('li', {}, h('span', { class: 'sw sw-added', 'aria-hidden': 'true' }), 'Added'),
    h('li', {}, h('span', { class: 'sw sw-modified', 'aria-hidden': 'true' }), 'Modified'),
    h('li', {}, h('span', { class: 'sw sw-removed', 'aria-hidden': 'true' }), 'Removed'),
    h('li', {}, h('span', { class: 'sw sw-unchanged', 'aria-hidden': 'true' }), 'Unchanged')
  );
}

// Phases on one timeline, proportional to their effort.
function timelineBlock(phases) {
  const total = phases.reduce((n, p) => n + p.weeks, 0);
  const wk = (n) => `${Number.isInteger(n) ? n : n.toFixed(1)} wk`;
  return h(
    'figure',
    { class: 'roadmap' },
    h('figcaption', { class: 'topo-diff' }, `About ${wk(total)} in total`),
    h(
      'ol',
      { class: 'timeline' },
      phases.map((p, i) => {
        const seg = h('li', { class: `tseg t${i % 4}`, title: `${p.phase}: ${wk(p.weeks)}` }, h('span', { class: 'tname' }, p.phase), h('span', { class: 'tweeks' }, wk(p.weeks)));
        seg.style.flexGrow = String(p.weeks);
        return seg;
      })
    )
  );
}

// Likelihood × impact matrix with numbered risks, plus the list with mitigations.
function risksBlock(risks) {
  const L = ['low', 'medium', 'high'];
  const cell = (lik, imp) => {
    const here = risks.map((r, i) => ({ r, i })).filter(({ r }) => r.likelihood === lik && r.impact === imp);
    const sev = L.indexOf(lik) + L.indexOf(imp); // 0..4
    return h('td', { class: `rcell sev${sev}` }, here.map(({ r, i }) => h('span', { class: 'rdot', title: r.risk }, String(i + 1))));
  };
  return h(
    'div',
    { class: 'risks' },
    h(
      'table',
      { class: 'rmatrix' },
      h('caption', { class: 'visually-hidden' }, 'Risks by likelihood (columns) and impact (rows)'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'rcorner' }, 'Impact ↓'), L.map((l) => h('th', { scope: 'col' }, l)))),
      h('tbody', {}, [...L].reverse().map((imp) => h('tr', {}, h('th', { scope: 'row' }, imp), L.map((lik) => cell(lik, imp))))),
      h('tfoot', {}, h('tr', {}, h('td', {}), h('td', { colspan: '3', class: 'raxis' }, 'Likelihood →')))
    ),
    h(
      'ol',
      { class: 'rlist' },
      risks.map((r) => h('li', {}, h('p', { class: 'rtitle' }, r.risk), r.mitigation ? h('p', { class: 'rmit' }, h('span', { class: 'rmit-label' }, 'Mitigation: '), r.mitigation) : null))
    )
  );
}

// Which parts of the codebase change, and how much.
function areasBlock(areas) {
  const W = { small: 33, medium: 66, large: 100 };
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'code-impact' },
      h('caption', { class: 'visually-hidden' }, 'Size of the change per area of the codebase'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Area'), h('th', { scope: 'col' }, 'Change'), h('th', { scope: 'col' }, 'Files'))),
      h(
        'tbody',
        {},
        areas.map((a) => {
          const bar = h('span', { class: `cbar c-${a.size}` });
          bar.style.width = `${W[a.size]}%`;
          return h('tr', {}, h('th', { scope: 'row' }, h('code', {}, a.area)), h('td', {}, h('span', { class: 'ctrack' }, bar), h('span', { class: 'csize' }, a.size)), h('td', { class: 'cfiles' }, a.files ?? '–'));
        })
      )
    )
  );
}

// Numbers today vs with this option: two bars per metric on a shared scale, and the delta.
function metricsBlock(list) {
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'metrics' },
      h('caption', { class: 'visually-hidden' }, 'Metrics today and with this option'),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Metric'), h('th', { scope: 'col' }, 'Today → with this option'), h('th', { scope: 'col' }, 'Change'))),
      h(
        'tbody',
        {},
        list.map((m) => {
          const unit = m.unit ? ` ${m.unit}` : '';
          const max = Math.max(Math.abs(m.today ?? 0), Math.abs(m.after)) || 1;
          const bar = (v, cls) => {
            const el = h('span', { class: `mbar ${cls}` });
            el.style.width = `${Math.max(2, (70 * Math.abs(v)) / max)}%`; // 70%: room for the value label
            return h('span', { class: 'mtrack' }, el, h('span', { class: 'mval' }, `${fmtNum(v)}${unit}`));
          };
          let delta = h('span', { class: 'mdelta same' }, '–');
          if (m.today != null && m.today !== m.after) {
            const good = m.better === 'lower' ? m.after < m.today : m.after > m.today;
            const pct = m.today !== 0 ? Math.round((100 * (m.after - m.today)) / Math.abs(m.today)) : null;
            delta = h('span', { class: `mdelta ${good ? 'good' : 'bad'}` }, pct == null ? `${m.after > m.today ? '+' : ''}${fmtNum(m.after - m.today)}${unit}` : `${pct > 0 ? '+' : ''}${pct}%`);
          } else if (m.today != null) delta = h('span', { class: 'mdelta same' }, 'same');
          return h(
            'tr',
            {},
            h('th', { scope: 'row' }, m.label, m.note ? h('span', { class: 'note' }, m.note) : null),
            h('td', { class: 'mbars' }, m.today != null ? bar(m.today, 'today') : null, bar(m.after, 'after')),
            h('td', {}, delta)
          );
        })
      )
    ),
    h('ul', { class: 'legend' }, h('li', {}, h('span', { class: 'sw sw-today', 'aria-hidden': 'true' }), 'Today'), h('li', {}, h('span', { class: 'sw sw-after', 'aria-hidden': 'true' }), 'With this option'))
  );
}

// Grouped horizontal bars: one row per item, one bar per series, on a shared scale.
function chartBlock(c) {
  const max = Math.max(...c.items.flatMap((it) => it.values.map(Math.abs))) || 1;
  const unit = c.unit ? ` ${c.unit}` : '';
  return h(
    'figure',
    { class: 'chart' },
    h('ul', { class: 'legend' }, c.series.map((name, i) => h('li', {}, h('span', { class: `sw sw-s${i}`, 'aria-hidden': 'true' }), name))),
    h(
      'dl',
      { class: 'bars' },
      c.items.map((it) => [
        h('dt', {}, it.label),
        h(
          'dd',
          {},
          it.values.map((v, i) => {
            const el = h('span', { class: `cbar2 s${i}`, title: `${c.series[i]}: ${fmtNum(v)}${unit}` });
            el.style.width = `${Math.max(1, (75 * Math.abs(v)) / max)}%`;
            return h('span', { class: 'crow' }, el, h('span', { class: 'cval' }, `${fmtNum(v)}${unit}`));
          })
        ),
      ])
    )
  );
}

// A hierarchy from slash paths; parents are implied. Changed entries are marked.
function treeBlock(t) {
  const root = { children: new Map(), item: null };
  for (const it of t.items) {
    let node = root;
    for (const part of it.path.split('/').filter(Boolean)) {
      if (!node.children.has(part)) node.children.set(part, { children: new Map(), item: null });
      node = node.children.get(part);
    }
    node.item = it;
  }
  const list = (node) =>
    h(
      'ul',
      { class: 'btree' },
      [...node.children].map(([name, n]) => {
        const change = n.item?.change ?? 'unchanged';
        return h(
          'li',
          { class: `ch-${change}` },
          h('span', { class: 'bt-row' }, h('span', { class: 'bt-name' }, n.children.size ? `${name}/` : name), mark(change), n.item?.note ? h('span', { class: 'bt-note' }, n.item.note) : null),
          n.children.size ? list(n) : null
        );
      })
    );
  return h('div', {}, h('figure', { class: 'btree-fig' }, t.caption ? h('figcaption', { class: 'topo-diff' }, t.caption) : null, list(root)), changeLegend(t.items));
}

// Participants as columns, messages top to bottom (a sequence diagram).
function sequenceBlock(q) {
  const COL = 170;
  const PAD = 20;
  const HEAD = 36;
  const ROW = 46;
  const n = q.participants.length;
  const col = new Map(q.participants.map((p, i) => [p.id, i]));
  const x = (id) => PAD + col.get(id) * COL + COL / 2;
  const top = PAD + HEAD + 34;
  const w = PAD * 2 + n * COL;
  const height = top + q.messages.length * ROW + 10;
  const defs = s(
    'defs',
    {},
    ['same', 'added', 'removed'].map((st) =>
      s('marker', { id: `seq-${st}`, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, s('path', { d: 'M0,0 L10,5 L0,10 z', class: `arrow-${st}` }))
    )
  );
  const heads = q.participants.map((p) => {
    const cx = x(p.id);
    return s(
      'g',
      { class: 'seq-head' },
      s('rect', { x: cx - (COL - 24) / 2, y: PAD, width: COL - 24, height: HEAD, rx: 8 }),
      s('text', { x: cx, y: PAD + HEAD / 2 + 4, 'text-anchor': 'middle' }, p.label),
      s('line', { x1: cx, y1: PAD + HEAD, x2: cx, y2: height - 4, class: 'seq-life' })
    );
  });
  const msgs = q.messages.map((m, i) => {
    const change = m.change ?? 'unchanged';
    const st = change === 'added' ? 'added' : change === 'removed' ? 'removed' : 'same';
    const y = top + i * ROW;
    const x1 = x(m.from);
    const x2 = x(m.to);
    const label = `${i + 1}. ${m.label}`;
    const title = s('title', {}, `${label}${m.note ? ` (${m.note})` : ''}${change !== 'unchanged' ? ` [${change}]` : ''}`);
    if (m.from === m.to) {
      return s(
        'g',
        { class: `seq-msg ${change}` },
        title,
        s('path', { d: `M${x1},${y} h34 v16 h-32`, 'marker-end': `url(#seq-${st})` }),
        s('text', { x: x1 + 40, y: y + 4, class: 'seq-label' }, label)
      );
    }
    const dir = x2 > x1 ? 1 : -1;
    return s(
      'g',
      { class: `seq-msg ${change}` },
      title,
      s('line', { x1, y1: y, x2: x2 - dir * 2, y2: y, 'marker-end': `url(#seq-${st})` }),
      s('text', { x: (x1 + x2) / 2, y: y - 7, 'text-anchor': 'middle', class: 'seq-label' }, label)
    );
  });
  const svg = s('svg', { class: 'diagram seq', viewBox: `0 0 ${w} ${height}`, width: w, height, role: 'img', 'aria-label': q.caption ?? 'Sequence diagram' }, defs, heads, msgs);
  return h('div', {}, h('figure', { class: 'topo' }, q.caption ? h('figcaption', { class: 'topo-diff' }, q.caption) : null, svg), changeLegend(q.messages));
}

// Data model: one card per entity with its fields, then the relations between them.
function entitiesBlock(e) {
  const name = new Map(e.entities.map((x) => [x.id, x.name]));
  const CARD = { '1-1': '1 — 1', '1-n': '1 — n', 'n-n': 'n — n' };
  return h(
    'div',
    { class: 'entities' },
    h(
      'div',
      { class: 'ent-grid' },
      e.entities.map((x) => {
        const change = x.change ?? 'unchanged';
        return h(
          'article',
          { class: `ent ch-${change}` },
          h('header', { class: 'ent-head' }, h('strong', {}, x.name), mark(change)),
          x.fields.length
            ? h(
                'ul',
                { class: 'ent-fields' },
                x.fields.map((f) => h('li', { class: `ch-${f.change ?? 'unchanged'}` }, h('span', { class: 'ef-name' }, f.name), f.type ? h('span', { class: 'ef-type' }, f.type) : null, mark(f.change)))
              )
            : null
        );
      })
    ),
    e.relations.length
      ? h(
          'ul',
          { class: 'rels', 'aria-label': 'Relations' },
          e.relations.map((r) => h('li', {}, h('strong', {}, name.get(r.from)), h('span', { class: 'rel-card' }, r.cardinality ? CARD[r.cardinality] : '→'), h('strong', {}, name.get(r.to)), r.label ? h('span', { class: 'hint' }, ` · ${r.label}`) : null))
        )
      : null,
    changeLegend(e.entities.concat(e.entities.flatMap((x) => x.fields)))
  );
}

function tableBlock(t) {
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'btable' },
      h('thead', {}, h('tr', {}, t.columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, t.rows.map((r) => h('tr', {}, r.map((cell, i) => (i === 0 ? h('th', { scope: 'row' }, cell) : h('td', {}, cell))))))
    )
  );
}

// An illustrative snippet, optionally before/after. Not a project file: no links, no disk reads.
function codeBlock(c) {
  const pane = (title, text) =>
    h(
      'figure',
      { class: 'code-pane' },
      h('figcaption', {}, h('strong', {}, title), c.language ? h('code', {}, c.language) : null),
      h('pre', { class: 'code-block', tabindex: '0', 'aria-label': title }, h('code', {}, toLines(text).map((l, i) => h('span', { class: 'cl', 'data-n': String(i + 1) }, `${l}\n`))))
    );
  return h(
    'div',
    { class: 'snippet' },
    c.caption ? h('p', { class: 'topo-diff' }, c.caption) : null,
    h('div', { class: `panes${c.before ? '' : ' single'}` }, c.before ? pane('Today', c.before) : null, pane(c.before ? 'With this option' : 'Example', c.after))
  );
}

function textBlock(t) {
  return h('div', { class: `callout tone-${t.tone ?? 'info'}` }, markdown(t.markdown));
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
  aborted: ['The agent cancelled this request.', 'Nothing was recorded.'],
  expired: ['This deep dive is no longer available.', 'It expired, or the agent session that opened it has ended.'],
};
function closed(status) {
  if (state.closed) return;
  state.closed = true;
  state.timers.forEach(clearInterval);
  $('select-btn').disabled = true;
  $('timer').textContent = '';
  const [title, detail] = CLOSED[status] ?? CLOSED.expired;
  showBanner(status === 'decided' ? 'ok' : 'warn', title, detail);
  if (!state.snap) $('title').textContent = 'Deep dive unavailable';
}
