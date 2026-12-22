// reasonBoard block renderers, shared by the decision page (app.js: its overview) and the deep-dive
// pages (dive.js). One renderer per block kind of src/blocks.ts: render(kind, data, block) -> element.
// SECURITY: all data was written by an LLM: text nodes only, never HTML, never style attributes
// (sizes are set through the CSSOM, which the CSP allows).
import { h, s, api, markdown, diagram, loadRefs, refs, fileLink } from './shared.js';
import { tr, trWord, serverText, pageLang } from './i18n.js';
import { zoomable } from './zoom.js';

const state = {}; // the files block keeps its view state here (one files block per page)

export const RENDER = {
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


/** Render one block, or null when its kind is unknown or its data missing. */
export function renderBlock(b, data = b.data) {
  return data == null ? null : RENDER[b.kind]?.(data, b) ?? null;
}

const MARK = { added: '+', modified: '~', removed: '−' };
const mark = (change) => (MARK[change] ? h('span', { class: `cmark ch-${change}`, 'aria-label': tr(`change.${change}`), title: tr(`change.${change}`) }, MARK[change]) : null);
const fmtNum = (n) => n.toLocaleString(pageLang, { maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2 });

// Impact: a diverging bar per dimension, -2 (worse) .. +2 (better). A table underneath.
function impactBlock(impact) {
  const sign = (n) => (n > 0 ? `+${n}` : String(n));
  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      { class: 'impact' },
      h('caption', { class: 'visually-hidden' }, tr('impact.caption')),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, tr('impact.dimension')), h('th', { scope: 'col' }, h('span', { class: 'axis-labels' }, h('span', {}, tr('impact.worse')), h('span', {}, tr('impact.better')))), h('th', { scope: 'col' }, tr('impact.why')))),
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

// An SVG diagram in its figure, with the zoom buttons under it, next to the change legend. The page draws
// its blocks again when the decision changes: the same diagram keeps its zoom and scroll position.
const views = new Map(); // the block's data -> its view (ui/zoom.js)
function diagramFigure(data, svg, changes) {
  const key = JSON.stringify(data);
  if (!views.has(key)) views.set(key, { zoom: null, left: null, top: 0 });
  const fig = h('figure', { class: 'topo' }, data.caption ? h('figcaption', { class: 'topo-diff' }, data.caption) : null, svg);
  return h('div', {}, fig, h('div', { class: 'topo-foot' }, changeLegend(changes), zoomable(fig, views.get(key)).controls));
}

// Boxes and arrows: the shared graph renderer, with explicit changes on nodes and edges.
function graphBlock(g, b) {
  const { svg } = diagram({ nodes: g.nodes, edges: g.edges }, null, false, b.title ?? tr('diagram.generic'), { showDropped: true });
  return diagramFigure(g, svg, g.nodes.concat(g.edges));
}

// A few example screens, before and after, as low-fidelity wireframes.
function wireframesBlock(list) {
  return h(
    'div',
    { class: 'wire-examples' },
    h('p', { class: 'hint' }, tr('wire.examples', { n: list.length })),
    h('div', { class: 'wire-grid' }, list.map((w) =>
      h(
        'figure',
        { class: 'wire-example' },
        h('figcaption', {}, h('strong', {}, w.screen), w.note ? h('span', { class: 'hint' }, ` · ${w.note}`) : null),
        h(
          'div',
          { class: 'wire-pair' },
          w.before ? phone(w.before, tr('today')) : null,
          w.before ? h('span', { class: 'wire-arrow', 'aria-hidden': 'true' }, '→') : null,
          phone(w.after, tr('after'))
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
      { class: 'phone-screen', 'aria-label': tr('wire.screen', { when: label }) },
      screen.blocks.map((b) =>
        h(
          'li',
          { class: `wb wb-${b.kind} ch-${b.change ?? 'unchanged'}`, title: `${tr(`wire.${b.kind}`)}${b.change && b.change !== 'unchanged' ? ` (${tr(`change.${b.change}`)})` : ''}` },
          h('span', { class: 'wb-label' }, b.label),
          MARK[b.change] ? h('span', { class: 'wb-mark', 'aria-label': tr(`change.${b.change}`) }, MARK[b.change]) : null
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
  moved: { label: tr('status.moved'), cls: 'st-moved' },
  'moved-edited': { label: tr('status.moved-edited'), cls: 'st-moved-edited' },
  new: { label: tr('status.new'), cls: 'st-new' },
  edited: { label: tr('status.edited'), cls: 'st-edited' },
  removed: { label: tr('status.removed'), cls: 'st-removed' },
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
      ? tr('files.loading')
      : !f.tree?.files?.length
        ? tr('files.unavailable')
        : focus
          ? tr('files.focus', { n: total })
          : tr('files.today', { n: total });
  box.replaceChildren(
    h('ul', { class: 'st-legend', 'aria-label': tr('files.legend') }, counts.map(([k, n]) => h('li', { class: STATUS[k].cls }, `${STATUS[k].label} (${n})`))),
    h('p', { class: 'hint' }, note, ' ', tr('files.click')),
    h(
      'div',
      { class: 'trees' },
      treePanel(tr('today'), before, mark.before, tr('files.count', { n: before.length })),
      treePanel(tr('after'), after, mark.after, tr('files.count', { n: after.length }))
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
      mark.before.set(c.path, { c, text: `[${STATUS.edited.label}]` });
      mark.after.set(c.path, { c, text: `[${STATUS.edited.label}]` });
    } else if (c.status === 'removed') {
      before.add(c.path);
      mark.before.set(c.path, { c, text: `[${STATUS.removed.label}]` });
    } else if (c.status === 'new') {
      mark.after.set(c.path, { c, text: `[${STATUS.new.label}]` });
    } else {
      before.add(c.from);
      const what = STATUS[c.status].label;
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
      open?.setAttribute('aria-label', tr('files.open', { file: full }));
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
    el.replaceChildren(h('p', { class: 'hint' }, tr('files.reading')));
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
    c.hunks ? h('span', { class: 'hint' }, tr('files.changes', { n: c.hunks.length })) : null,
    c.note ? h('span', { class: 'hint' }, c.note) : null,
    h(
      'div',
      { class: 'viewer-tools' },
      usable
        ? h(
            'div',
            { class: 'mode', role: 'group', 'aria-label': tr('files.view') },
            [
              ['main', tr('files.main')],
              ['whole', tr('files.whole')],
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
        ' ',
        tr('files.tint')
      )
    )
  );

  let body;
  if (c.hunks && !usable) {
    const why = !today ? tr('files.alone.unavailable', { error: fileError(before?.error) }) : spliced.error;
    body = [h('p', { class: 'viewer-warn', role: 'status' }, tr('files.alone', { why })), ...c.hunks.map((hk, i) => hunkAlone(hk, i, c.path))];
  } else if (usable && f.mode === 'main') {
    body = mainChanges(today, spliced, c.path, beforePath);
  } else {
    body = [wholeFile(c, beforePath, before, today, spliced)];
  }
  el.replaceChildren(head, ...body);
}

const fileError = (error) => (error ? serverText(error) : tr('error.unknown'));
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
      return { error: tr('files.alone.lines', { from: hk.startLine, to: hk.endLine, total: today.length }) };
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
  const gap = (n) => (n > 0 ? h('p', { class: 'gap' }, tr('files.gap', { n })) : null);
  // 0-based [a, b) ranges as people read them
  const range = (a, b, today) => (b === a ? (today ? tr('files.insert', { line: a + 1 }) : STATUS.removed.label) : b - a === 1 ? tr('files.line', { line: a + 1 }) : tr('files.lines', { from: a + 1, to: b }));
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
        { class: 'hunk', 'aria-label': sp.label ?? tr('files.change', { n: i + 1 }) },
        h('header', { class: 'hunk-head' }, h('strong', {}, sp.label ?? tr('files.change', { n: i + 1 })), h('span', { class: 'hint' }, tr('files.ranges', { today: range(sp.ts, sp.te, true), after: range(sp.as, sp.ae, false) }))),
        h('div', { class: 'panes' }, codePane(tr('today'), beforePath, excerpt(today, tFrom, tTo, sp.ts, sp.te), 'old'), codePane(tr('after'), path, excerpt(after, aFrom, aTo, sp.as, sp.ae), 'new'))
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
    ? codePane(tr('today'), null, null, 'old')
    : !today
      ? codePane(tr('today'), beforePath, null, 'old', before?.error)
      : codePane(tr('today'), beforePath, numbered(today, (spliced?.spans ?? []).map((s) => [s.ts, s.te])), 'old');
  let afterPane;
  if (c.status === 'removed') afterPane = codePane(tr('after'), null, null, 'new');
  else if (c.status === 'new') afterPane = codePane(tr('files.after.main'), c.path, numbered(toLines(c.content)), 'new');
  else if (c.status === 'moved') afterPane = codePane(tr('after'), c.path, today ? numbered(today) : null, 'new', before?.error);
  else afterPane = codePane(tr('after'), c.path, numbered(spliced.after, spliced.spans.map((s) => [s.as, s.ae])), 'new');
  return h('div', { class: 'panes' }, todayPane, afterPane);
}

function hunkAlone(hk, i, path) {
  return h(
    'section',
    { class: 'hunk' },
    h('header', { class: 'hunk-head' }, h('strong', {}, hk.label ?? tr('files.change', { n: i + 1 })), h('span', { class: 'hint' }, tr('files.lines.today', { from: hk.startLine, to: hk.endLine }))),
    codePane(tr('after'), path, toLines(hk.content).map((text, j) => ({ n: hk.startLine + j, text, changed: true })), 'new')
  );
}

function codePane(title, filePath, rows, side, error) {
  const head = h('figcaption', {}, h('strong', {}, title), filePath ? h('code', {}, filePath) : null);
  if (!filePath) {
    const msg = tr(side === 'old' ? 'files.none.yet' : 'files.gone');
    return h('figure', { class: 'code-pane empty' }, head, h('p', { class: 'pane-empty' }, msg));
  }
  if (!rows) return h('figure', { class: 'code-pane empty' }, head, h('p', { class: 'pane-empty' }, tr('files.current.unavailable', { error: fileError(error) })));
  const tint = state.files.highlight;
  if (side === 'old' && refs.files?.has(filePath)) {
    const at = (rows.find((r) => r.changed) ?? rows[0])?.n;
    head.append(fileLink(filePath, at, tr('files.open.short'), filePath));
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
  const wrap = h('div', { class: 'journeys tabbed' });
  let current = 0;
  const draw = () => {
    const j = list[current] ?? list[0];
    wrap.replaceChildren(
      h(
        'nav',
        { class: 'tabs', role: 'tablist', 'aria-label': tr('steps.tabs') },
        list.map((x, i) =>
          h(
            'button',
            {
              type: 'button',
              class: 'tab',
              role: 'tab',
              title: x.title,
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
        { class: 'journey-fig tab-body', role: 'tabpanel' },
        j.summary ? h('figcaption', { class: 'topo-diff' }, j.summary) : null,
        h(
          'ol',
          { class: 'journey', 'aria-label': tr('steps.list', { flow: j.title }) },
          j.steps.map((st, i) => {
            const change = st.change ?? 'unchanged';
            return h(
              'li',
              { class: `jstep ch-${change} actor-${st.actor === 'user' ? 'user' : 'system'}` },
              h('span', { class: 'jnum', 'aria-hidden': 'true' }, String(i + 1)),
              st.actor ? h('span', { class: 'jactor' }, trWord(`actor.${st.actor}`, st.actor)) : null,
              h(change === 'removed' ? 'del' : 'p', { class: 'jlabel' }, st.label),
              change !== 'unchanged' ? h('span', { class: `jchange ch-${change}` }, tr(`change.${change}`)) : null,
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
export function changeLegend(items) {
  return items.some((x) => x.change && x.change !== 'unchanged') ? legend() : null;
}

export function legend() {
  return h(
    'ul',
    { class: 'legend', 'aria-label': tr('legend') },
    h('li', {}, h('span', { class: 'sw sw-added', 'aria-hidden': 'true' }), tr('legend.added')),
    h('li', {}, h('span', { class: 'sw sw-modified', 'aria-hidden': 'true' }), tr('legend.modified')),
    h('li', {}, h('span', { class: 'sw sw-removed', 'aria-hidden': 'true' }), tr('legend.removed')),
    h('li', {}, h('span', { class: 'sw sw-unchanged', 'aria-hidden': 'true' }), tr('legend.unchanged'))
  );
}

// Phases in order, all the same size: an order of work, never a schedule (no durations, no dates).
function timelineBlock(phases) {
  return h(
    'figure',
    { class: 'roadmap' },
    h(
      'ol',
      { class: 'timeline', 'aria-label': tr('timeline.label') },
      phases.map((p, i) =>
        h(
          'li',
          { class: `tseg t${i % 4}`, title: p.note ? `${p.phase}: ${p.note}` : p.phase },
          h('span', { class: 'tname' }, `${i + 1}. ${p.phase}`),
          p.note ? h('span', { class: 'tweeks' }, p.note) : null
        )
      )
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
      h('caption', { class: 'visually-hidden' }, tr('risks.caption')),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'rcorner' }, tr('risks.impact')), L.map((l) => h('th', { scope: 'col' }, tr(`risks.likelihood.${l}`))))),
      h('tbody', {}, [...L].reverse().map((imp) => h('tr', {}, h('th', { scope: 'row' }, tr(`level.${imp}`)), L.map((lik) => cell(lik, imp))))),
      h('tfoot', {}, h('tr', {}, h('td', {}), h('td', { colspan: '3', class: 'raxis' }, tr('risks.likelihood'))))
    ),
    h(
      'ol',
      { class: 'rlist' },
      risks.map((r) => h('li', {}, h('p', { class: 'rtitle' }, r.risk), r.mitigation ? h('p', { class: 'rmit' }, h('span', { class: 'rmit-label' }, tr('risks.mitigation')), ' ', r.mitigation) : null))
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
      h('caption', { class: 'visually-hidden' }, tr('areas.caption')),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, tr('areas.area')), h('th', { scope: 'col' }, tr('areas.change')), h('th', { scope: 'col' }, tr('areas.files')))),
      h(
        'tbody',
        {},
        areas.map((a) => {
          const bar = h('span', { class: `cbar c-${a.size}` });
          bar.style.width = `${W[a.size]}%`;
          return h('tr', {}, h('th', { scope: 'row' }, h('code', {}, a.area)), h('td', {}, h('span', { class: 'ctrack' }, bar), h('span', { class: 'csize' }, tr(`size.${a.size}`))), h('td', { class: 'cfiles' }, a.files ?? '–'));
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
      h('caption', { class: 'visually-hidden' }, tr('metrics.caption')),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, tr('metrics.metric')), h('th', { scope: 'col' }, tr('metrics.values')), h('th', { scope: 'col' }, tr('metrics.change')))),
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
          } else if (m.today != null) delta = h('span', { class: 'mdelta same' }, tr('metrics.same'));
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
    h('ul', { class: 'legend' }, h('li', {}, h('span', { class: 'sw sw-today', 'aria-hidden': 'true' }), tr('today')), h('li', {}, h('span', { class: 'sw sw-after', 'aria-hidden': 'true' }), tr('after')))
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
    const title = s('title', {}, `${label}${m.note ? ` (${m.note})` : ''}${change !== 'unchanged' ? ` [${tr(`change.${change}`)}]` : ''}`);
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
  const svg = s('svg', { class: 'diagram seq', viewBox: `0 0 ${w} ${height}`, width: w, height, role: 'img', 'aria-label': q.caption ?? tr('sequence.label') }, defs, heads, msgs);
  return diagramFigure(q, svg, q.messages);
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
          { class: 'rels', 'aria-label': tr('entities.relations') },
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
    h('div', { class: `panes${c.before ? '' : ' single'}` }, c.before ? pane(tr('today'), c.before) : null, pane(tr(c.before ? 'after' : 'code.example'), c.after))
  );
}

function textBlock(t) {
  return h('div', { class: `callout tone-${t.tone ?? 'info'}` }, markdown(t.markdown));
}
