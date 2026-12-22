// reasonBoard shared UI module: used by the decision page (app.js) and the deep-dive pages (dive.js).
// SECURITY: every string from the server was written by an LLM that read arbitrary code.
// It is rendered with text nodes / textContent ONLY. Never innerHTML, never style attributes
// (the CSP forbids inline styles; use classes or the CSSOM).

import { uiLang, tr, trWord, rich } from './i18n.js';

export const $ = (id) => document.getElementById(id);
export const SVG_NS = 'http://www.w3.org/2000/svg';

// ---------- tiny DOM helpers ----------
export function h(tag, attrs = {}, ...kids) {
  return build(document.createElement(tag), attrs, kids);
}
export function s(tag, attrs = {}, ...kids) {
  return build(document.createElementNS(SVG_NS, tag), attrs, kids);
}
function build(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// ---------- API ----------
// Both /d/<id> and /d/<id>/options/<optionId> carry the decision id in the second segment.
export const decisionId = location.pathname.split('/')[2];
export const token = new URLSearchParams(location.search).get('t') ?? '';
export function api(path = '', init = {}) {
  const headers = { 'x-reasonboard-token': token, 'x-reasonboard-presence': presence() };
  if (init.body) headers['content-type'] = 'application/json';
  return fetch(`/api/decisions/${decisionId}${path}`, { ...init, headers });
}

// ---------- presence: is the developer in the view? ----------
// Every request says whether this tab has the developer's focus. When they leave the view (for the
// agent's chat, say) the agent stops waiting a few seconds later, so they can answer there instead.
const tabId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const inView = () => document.visibilityState === 'visible' && document.hasFocus();
const presence = () => `${tabId}:${inView() ? 1 : 0}`;

/** Report focus changes at once (`report` re-polls), and a closing tab as gone. */
export function watchPresence(report) {
  let last = inView();
  const changed = () => {
    if (inView() === last) return;
    last = inView();
    report();
  };
  window.addEventListener('focus', changed);
  window.addEventListener('blur', changed);
  document.addEventListener('visibilitychange', changed);
  window.addEventListener('pagehide', () => {
    fetch(`/api/decisions/${decisionId}?ping`, { headers: { 'x-reasonboard-token': token, 'x-reasonboard-presence': `${tabId}:0` }, keepalive: true }).catch(() => {});
  });
}
export const pageUrl = (optionId) => `/d/${decisionId}${optionId ? `/options/${encodeURIComponent(optionId)}` : ''}?t=${encodeURIComponent(token)}`;

// ---------- markdown (safe subset: headings, lists, paragraphs, **bold**, `code`) ----------
export function markdown(src) {
  const out = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (para.length) out.push(h('p', {}, inline(para.join(' '))));
    para = [];
  };
  const flushList = () => {
    if (list) out.push(list);
    list = null;
  };
  let fence = null; // lines of an open ``` block
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.trim();
    let m;
    if (line.startsWith('```')) {
      if (fence) {
        out.push(h('pre', {}, h('code', {}, fence.join('\n'))));
        fence = null;
      } else {
        flushPara();
        flushList();
        fence = [];
      }
    } else if (fence) {
      fence.push(raw);
    } else if (!line) {
      flushPara();
      flushList();
    } else if ((m = /^>\s?(.*)$/.exec(line))) {
      flushPara();
      flushList();
      const last = out.at(-1);
      if (last?.tagName === 'BLOCKQUOTE') last.append(' ', ...inline(m[1]));
      else out.push(h('blockquote', {}, inline(m[1])));
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flushPara();
      flushList();
      out.push(h(m[1].length <= 2 ? 'h3' : 'h4', {}, inline(m[2])));
    } else if ((m = /^([-*+]|\d+[.)])\s+(.*)$/.exec(line))) {
      flushPara();
      const ordered = /\d/.test(m[1]);
      if (!list || (list.tagName === 'OL') !== ordered) {
        flushList();
        list = h(ordered ? 'ol' : 'ul');
      }
      list.append(h('li', {}, inline(m[2])));
    } else {
      flushList();
      para.push(line);
    }
  }
  if (fence) out.push(h('pre', {}, h('code', {}, fence.join('\n'))));
  flushPara();
  flushList();
  return out;
}
// Inline Markdown in one left-to-right scan: `code`, **bold**, *italic*. The earliest marker
// wins, so `src/*.ts` stays code, and bold/italic content is parsed recursively (may hold code).
const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*?[^*\s])?)\*/g;
export function inline(text) {
  const out = [];
  const re = new RegExp(INLINE);
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(h('code', {}, m[1]));
    else if (m[2] !== undefined) out.push(h('strong', {}, inline(m[2])));
    else out.push(h('em', {}, inline(m[3])));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// ---------- options ----------
export const LEVEL = {
  effort: { low: 'good', medium: 'mid', high: 'bad' },
  risk: { low: 'good', medium: 'mid', high: 'bad' },
  reversibility: { easy: 'good', moderate: 'mid', hard: 'bad' },
};

export function badge(label, value, map) {
  return h('div', { class: `badge lv-${map[value] ?? 'mid'}` }, h('dt', {}, label), h('dd', {}, tr(`level.${value}`)));
}

/** Weighted fit of an option across the criteria, as a percentage (null without scores). */
export function fit(option, criteria) {
  let got = 0;
  let max = 0;
  for (const c of criteria) {
    const sc = option.scores.find((x) => x.criterionId === c.id);
    if (!sc) continue;
    got += sc.score * c.weight;
    max += 5 * c.weight;
  }
  return max ? Math.round((100 * got) / max) : null;
}

/** The pros and cons of an option, as on its card. */
export function prosCons(option) {
  const list = (cls, title, items) => h('section', { class: cls, 'aria-label': title }, h('h4', {}, title), h('ul', {}, items.map((x) => h('li', {}, x))));
  return [list('pros', tr('card.pros'), option.pros), list('cons', tr('card.cons'), option.cons)];
}

/** A criterion's importance, as dots. */
export const weightDots = (weight) =>
  h('span', { class: 'weight', role: 'img', title: tr('matrix.importance', { weight }), 'aria-label': tr('matrix.importance', { weight }) }, '●'.repeat(weight) + '○'.repeat(5 - weight));

export const scoreChip = (score) => h('span', { class: `score s${score}`, title: tr('matrix.score', { score }) }, String(score));

// ---------- help: the "?" next to a control opens its part of the guide on the website ----------
// Fixed addresses, never agent text. Opening one is the developer's click: the page itself loads nothing from there,
// and the pages' no-referrer policy keeps their address (with its token) from the site.
const SITE = 'https://karin210.github.io/reasonBoard-website';
const SITE_LANGS = ['es']; // besides English, which has no prefix
const GUIDE = `${SITE}${SITE_LANGS.includes(uiLang) ? `/${uiLang}` : ''}/guide`;
// Anchors of the guide (src/lib/components/guide in the website's repository): renaming one there breaks its link here.
const HELP = {
  status: 'status-pill',
  editor: 'linked-editor',
  discussion: 'discussion-panel',
  topics: 'discussion-topics',
  start: 'discussion-topics',
  picker: 'context-picker',
  choice: 'your-choice',
  confirm: 'confirm-decision',
  stop: 'stop-task',
};

$('docs-link').href = GUIDE; // the top bar's Docs link: the guide in the page's language

/** The help link for a control. @param {keyof typeof HELP} topic */
export function helpLink(topic) {
  const label = tr('help.link', { topic: tr(`help.${topic}`) });
  return h('a', { class: 'help-link', href: `${GUIDE}#${HELP[topic]}`, target: '_blank', rel: 'noopener noreferrer', title: label, 'aria-label': label }, h('span', { 'aria-hidden': 'true' }, '?'));
}

/** `control` with its help link inside the same frame, which looks like the control (`cls`): a link can't go inside a button. */
export const withHelp = (control, topic, cls) => h('div', { class: `dock ${cls}` }, control, helpLink(topic));

// ---------- the agent's connection to the view: the pill in the top bar ----------
// The same on every page of a decision, with a coloured dot: green, the agent is waiting for you here;
// grey (pulsing), it is busy on something from here; amber, it is paused (not watching the page), with a note under
// the top bar saying how to get it back; after the decision closes, that the tab can be closed.
export const WAITING_TIP = tr('conn.waiting.tip');
const PAUSED_TIP = tr('conn.paused.tip');

/**
 * @param {'waiting' | 'warn' | 'busy' | 'away' | 'done'} kind
 * @param {'paused' | 'approval' | 'slow' | null} [noteKind] - the strip under the top bar, if any (note.* in ui/locales).
 *   The agent's client may ask for permission before each tool call, in its own window: reasonBoard only sees
 *   that the call doesn't come, so the notes say where to look, not what it is.
 */
export function showConnection(kind, label, title = '', noteKind = null) {
  const el = $('timer');
  el.className = `timer ${kind}`;
  if (!el.firstChild) el.append(h('span', { title }), helpLink('status')); // kept between updates, with its focus
  el.firstChild.textContent = label;
  el.firstChild.title = title;
  let note = $('conn-note');
  if (!noteKind) return void (note && (note.hidden = true));
  if (!note) {
    note = h('div', { id: 'conn-note', class: 'conn-note', role: 'status' }, h('p', { class: 'conn-note-inner' }));
    document.querySelector('.topbar').append(note); // in the sticky top bar: in view wherever you scroll
  }
  if (note.dataset.kind !== noteKind) {
    note.dataset.kind = noteKind; // only when it changes: a screen reader reads it out each time
    note.firstElementChild.replaceChildren(h('strong', {}, tr(`note.${noteKind}.title`)), ' ', ...rich(`note.${noteKind}`, { continue: h('kbd', {}, tr('continue')) }));
  }
  note.hidden = false;
}

/** The agent isn't on the page: it was told to stop waiting (Esc), or its next call never came. */
export function showAway(silent) {
  if (silent) showConnection('away', tr('conn.silent'), '', 'approval');
  else showConnection('away', tr('conn.paused'), PAUSED_TIP, 'paused');
}

/** What was asked for while the agent isn't on the page. */
export const queuedHint = (silent) =>
  tr(silent ? 'queued.silent' : 'queued.paused');

export function showBanner(kind, title, detail) {
  const b = $('banner');
  b.className = `banner ${kind}`;
  b.replaceChildren(h('p', { class: 'banner-title' }, h('strong', {}, title)), detail ? h('p', { class: 'banner-detail' }, detail) : null);
  b.hidden = false;
}

// ---------- graph diagrams ----------
const NODE_W = 178;
const NODE_H = 56;
const H_GAP = 40;
const V_GAP = 78;
const PAD = 28;

export function diagram(topo, base, isToday, label = tr('diagram.title'), { showDropped = true } = {}) {
  const nodes = topo.nodes.map((n) => ({ ...n, change: isToday ? 'unchanged' : n.change ?? 'unchanged' }));
  const ids = new Set(nodes.map((n) => n.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const key = (e) => `${e.from}\u2192${e.to}`;

  // Diff edges against today's topology (edges carry no `change` flag; we derive it).
  const EDGE_STATUS = { added: 'added', removed: 'removed' };
  let edges = topo.edges.map((e) => ({ ...e, status: EDGE_STATUS[e.change] ?? 'same' }));
  if (base) {
    const baseKeys = new Set(base.edges.map(key));
    const ownKeys = new Set(topo.edges.map(key));
    for (const e of edges) e.status = baseKeys.has(key(e)) ? 'same' : 'added';
    for (const e of base.edges) if (!ownKeys.has(key(e)) && ids.has(e.from) && ids.has(e.to)) edges.push({ ...e, status: 'removed' });
  }
  for (const e of edges) {
    if (byId.get(e.from)?.change === 'removed' || byId.get(e.to)?.change === 'removed') {
      e.status = 'removed';
      e.implied = true; // the struck-through node already says it; drawing it is just noise
    }
  }
  edges = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);

  // Lay out only the edges that exist in this option; dropped ones are drawn over the result.
  const { pos, width, height, layerOf, lanes } = layout(nodes, edges.filter((e) => e.status !== 'removed'));

  const defs = s(
    'defs',
    {},
    ['same', 'added', 'removed'].map((st) =>
      s(
        'marker',
        { id: `arrow-${st}`, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' },
        s('path', { d: 'M0,0 L10,5 L0,10 z', class: `arrow-${st}` })
      )
    )
  );

  const edgeEls = [];
  const labelEls = [];
  // draw removed edges first, then same, then added on top
  const order = { removed: 0, same: 1, added: 2 };
  const visible = edges.filter((e) => e.status !== 'removed' || (showDropped && !e.implied));
  for (const e of visible.sort((a, b) => order[a.status] - order[b.status])) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    let d;
    let mx;
    let my;
    if (layerOf.get(e.to) > layerOf.get(e.from)) {
      // Route: source bottom -> (vertical pass through each lane of a long edge) -> target top.
      const lane = e.status === 'removed' ? [] : lanes.get(key(e)) ?? [];
      let cx = a.x + NODE_W / 2;
      let cy = a.y + NODE_H;
      d = `M${cx},${cy}`;
      const segments = [];
      for (const p of lane) {
        const dy = (p.y - cy) / 2;
        segments.push([[cx, cy], [cx, cy + dy], [p.x, p.y - dy], [p.x, p.y]]);
        d += ` C${cx},${cy + dy} ${p.x},${p.y - dy} ${p.x},${p.y} L${p.x},${p.y + NODE_H}`;
        cx = p.x;
        cy = p.y + NODE_H;
      }
      const x2 = b.x + NODE_W / 2;
      const y2 = b.y;
      const dy = (y2 - cy) / 2;
      segments.push([[cx, cy], [cx, cy + dy], [x2, y2 - dy], [x2, y2]]);
      d += ` C${cx},${cy + dy} ${x2},${y2 - dy} ${x2},${y2 - 2}`;
      // Label on the last segment at t=0.62 (towards the target), not the midpoint: edges
      // fanning out of one node share their midpoint region, but their targets are spread apart.
      [mx, my] = bezier(...segments[segments.length - 1], 0.62);
    } else {
      // back edge or same layer: arc around the right side
      const x1 = a.x + NODE_W;
      const y1 = a.y + NODE_H / 2;
      const x2 = b.x + NODE_W;
      const y2 = b.y + NODE_H / 2;
      const bulge = Math.max(x1, x2) + 46;
      d = `M${x1},${y1} C${bulge},${y1} ${bulge},${y2} ${x2 + 2},${y2}`;
      mx = (x1 + 3 * bulge + 3 * bulge + x2) / 8;
      my = (y1 + y2) / 2;
    }
    edgeEls.push(s('path', { d, class: `edge ${e.status}`, 'marker-end': `url(#arrow-${e.status})` }, s('title', {}, `${e.from} → ${e.to}${e.label ? `: ${e.label}` : ''}`)));
    if (e.label) labelEls.push(s('text', { x: mx, y: my + 3.5, 'text-anchor': 'middle', class: `elabel ${e.status}` }, truncate(e.label, 28)));
  }

  const MARK = { added: '+', modified: '~', removed: '−' };
  const nodeEls = nodes.map((n) => {
    const p = pos.get(n.id);
    const lines = wrap(n.label, 22, 2);
    const cx = p.x + NODE_W / 2;
    const textY = lines.length === 1 ? [p.y + 38] : [p.y + 33, p.y + 48];
    return s(
      'g',
      { class: `node ${n.change}` },
      s('title', {}, `${n.label}${n.kind ? ` (${trWord(`kind.${n.kind}`, n.kind)})` : ''}${n.change !== 'unchanged' ? ` [${tr(`change.${n.change}`)}]` : ''}`),
      s('rect', { x: p.x, y: p.y, width: NODE_W, height: NODE_H, rx: n.kind === 'external' ? 22 : 9 }),
      n.kind ? s('text', { x: cx, y: p.y + 16, 'text-anchor': 'middle', class: 'kind' }, trWord(`kind.${n.kind}`, n.kind).toUpperCase()) : null,
      lines.map((l, i) => s('text', { x: cx, y: textY[i], 'text-anchor': 'middle', class: 'label' }, l)),
      MARK[n.change] ? s('text', { x: p.x + NODE_W - 12, y: p.y + 17, 'text-anchor': 'middle', class: 'mark' }, MARK[n.change]) : null
    );
  });

  const extraRight = visible.some((e) => !(layerOf.get(e.to) > layerOf.get(e.from))) ? 60 : 0;
  const w = width + extraRight;
  const svg = s(
    'svg',
    { class: 'diagram', viewBox: `0 0 ${w} ${height}`, width: w, height, role: 'img', 'aria-label': tr('diagram.name', { name: label }) },
    defs,
    s('g', {}, edgeEls),
    s('g', {}, nodeEls),
    s('g', {}, labelEls)
  );

  // one-line summary of what changes vs today
  let diff = '';
  if (!isToday) {
    const count = (c) => nodes.filter((n) => n.change === c).length;
    const parts = [];
    for (const c of ['added', 'modified', 'removed']) if (count(c)) parts.push(tr(`diagram.diff.${c}`, { n: count(c) }));
    const ea = edges.filter((e) => e.status === 'added').length;
    const er = edges.filter((e) => e.status === 'removed').length;
    if (base && (ea || er)) parts.push(tr('diagram.diff.edges', { added: ea, removed: er }));
    diff = parts.length ? tr('diagram.diff', { changes: parts.join(' · ') }) : tr('diagram.diff.none');
  }
  return { svg, diff };
}

// Layered layout: break cycles (DFS), rank by longest path, then reduce crossings with
// a few barycenter sweeps. Good enough for <= 30 nodes; no dependency needed.
export function layout(nodes, edges) {
  const ids = nodes.map((n) => n.id);
  const out = new Map(ids.map((id) => [id, []]));
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const e of edges) {
    out.get(e.from).push(e.to);
    indeg.set(e.to, indeg.get(e.to) + 1);
  }

  const succ = new Map(ids.map((id) => [id, []]));
  const mark = new Map();
  const visit = (u) => {
    mark.set(u, 1);
    for (const v of out.get(u)) {
      if (mark.get(v) === 1) continue; // back edge: ignore for ranking
      succ.get(u).push(v);
      if (!mark.has(v)) visit(v);
    }
    mark.set(u, 2);
  };
  [...ids].sort((a, b) => indeg.get(a) - indeg.get(b)).forEach((id) => mark.has(id) || visit(id));

  const pred = new Map(ids.map((id) => [id, []]));
  for (const [u, vs] of succ) for (const v of vs) pred.get(v).push(u);

  const layerOf = new Map();
  const rank = (v) => {
    if (layerOf.has(v)) return layerOf.get(v);
    layerOf.set(v, 0);
    const l = pred.get(v).length ? Math.max(...pred.get(v).map((u) => rank(u) + 1)) : 0;
    layerOf.set(v, l);
    return l;
  };
  ids.forEach(rank);

  // Split edges that span several layers with invisible "virtual" nodes, so crossing
  // reduction gives long edges their own lane instead of routing them through real nodes.
  const vPred = new Map(ids.map((id) => [id, []]));
  const vSucc = new Map(ids.map((id) => [id, []]));
  const vLayer = new Map(layerOf);
  const chains = new Map(); // "from→to" -> virtual node ids along the edge
  let vCount = 0;
  for (const [u, vs] of succ) {
    for (const v of vs) {
      let prev = u;
      const chain = [];
      chains.set(`${u}\u2192${v}`, chain);
      for (let l = layerOf.get(u) + 1; l < layerOf.get(v); l++) {
        const dummy = `\u0000v${vCount++}`;
        chain.push(dummy);
        vLayer.set(dummy, l);
        vPred.set(dummy, [prev]);
        vSucc.set(dummy, []);
        vSucc.get(prev).push(dummy);
        prev = dummy;
      }
      vSucc.get(prev).push(v);
      vPred.get(v).push(prev);
    }
  }
  const isVirtual = (id) => id.startsWith('\u0000');

  const layers = [];
  for (const [id, l] of vLayer) (layers[l] ??= []).push(id);
  for (let i = 0; i < layers.length; i++) layers[i] ??= [];

  const rel = () => {
    const m = new Map();
    for (const L of layers) L.forEach((id, i) => m.set(id, i - (L.length - 1) / 2));
    return m;
  };
  for (let pass = 0; pass < 8; pass++) {
    const down = pass % 2 === 0;
    const seq = layers.map((_, i) => i);
    if (!down) seq.reverse();
    for (const li of seq.slice(1)) {
      const r = rel();
      const neighbours = (id) => (down ? vPred.get(id) : vSucc.get(id));
      layers[li] = layers[li]
        .map((id, i) => {
          const ns = neighbours(id);
          const bary = ns.length ? ns.reduce((acc, x) => acc + r.get(x), 0) / ns.length : r.get(id);
          return { id, bary, i };
        })
        .sort((a, b) => a.bary - b.bary || a.i - b.i)
        .map((x) => x.id);
    }
  }

  // Virtual nodes take a narrow slot; real nodes a full one.
  const VIRTUAL_W = 24;
  const slotW = (id) => (isVirtual(id) ? VIRTUAL_W : NODE_W);
  const rowWidth = (L) => L.reduce((acc, id) => acc + slotW(id), 0) + Math.max(0, L.length - 1) * H_GAP;
  const maxRow = Math.max(NODE_W, ...layers.map(rowWidth));
  const width = PAD * 2 + maxRow;
  const height = PAD * 2 + layers.length * NODE_H + Math.max(0, layers.length - 1) * V_GAP;
  const pos = new Map();
  layers.forEach((L, li) => {
    let x = (width - rowWidth(L)) / 2;
    for (const id of L) {
      pos.set(id, { x, y: PAD + li * (NODE_H + V_GAP) });
      x += slotW(id) + H_GAP;
    }
  });
  // lanes: for each long edge, the x-centre/top-y of each virtual node it passes through
  const lanes = new Map();
  for (const [k, chain] of chains) if (chain.length) lanes.set(k, chain.map((id) => ({ x: pos.get(id).x + VIRTUAL_W / 2, y: pos.get(id).y })));
  return { pos, width, height, layerOf, lanes };
}

function bezier(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const f = (i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i];
  return [f(0), f(1)];
}

function wrap(text, max, maxLines) {
  const lines = [];
  let cur = '';
  for (const word of text.split(/\s+/)) {
    const next = cur ? `${cur} ${word}` : word;
    if (next.length <= max) cur = next;
    else {
      if (cur) lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = truncate(`${lines[maxLines - 1]}…`, max);
  }
  return lines.map((l) => truncate(l, max));
}
function truncate(t, max) {
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// ---------- "open in editor" links ----------
// References to project files, folders and functions become links that open the developer's editor.
// Only REAL references are linked: paths are matched against the project's file list and
// functions are linked only when the server finds where they are defined.
// Folders are copied instead of opened: editors open a folder as a new workspace window.

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
const fileUrl = (scheme) => (abs, line) => {
  const p = encPath(abs);
  return `${scheme}://file${p.startsWith('/') ? '' : '/'}${p}${line ? `:${line}` : ''}`;
};
const jetbrains = (scheme) => (abs, line) => `${scheme}://open?file=${encodeURIComponent(abs)}${line ? `&line=${line}` : ''}`;
export const EDITORS = {
  zed: { name: 'Zed', url: fileUrl('zed') },
  vscode: { name: 'VS Code', url: fileUrl('vscode') },
  cursor: { name: 'Cursor', url: fileUrl('cursor') },
  windsurf: { name: 'Windsurf', url: fileUrl('windsurf') },
  vscodium: { name: 'VSCodium', url: fileUrl('vscodium') },
  idea: { name: 'IntelliJ IDEA', url: jetbrains('idea') },
  webstorm: { name: 'WebStorm', url: jetbrains('webstorm') },
  pycharm: { name: 'PyCharm', url: jetbrains('pycharm') },
  phpstorm: { name: 'PhpStorm', url: jetbrains('phpstorm') },
  goland: { name: 'GoLand', url: jetbrains('goland') },
  rider: { name: 'Rider', url: jetbrains('rider') },
};

export const refs = { root: null, editor: 'vscode', files: null, dirs: null, symbols: new Map(), loading: null };

/** From every snapshot: where the project is and which editor links target. */
export function setWorkspace(ws) {
  if (!ws) return;
  refs.root = ws.root;
  if (ws.editor && ws.editor !== refs.editor) {
    refs.editor = ws.editor;
    for (const s of document.querySelectorAll('.editor-select')) s.value = ws.editor;
    for (const a of document.querySelectorAll('a.ref[data-path]')) decorate(a, a.dataset.path, a.dataset.line);
  }
}

export function editorHref(rel, line) {
  return refs.root ? EDITORS[refs.editor]?.url(`${refs.root}/${rel}`, line) ?? '#' : '#';
}

function decorate(a, rel, line, label) {
  a.href = editorHref(rel, line);
  a.title = tr(line ? 'link.open.line' : 'link.open', { file: label ?? rel, line, editor: EDITORS[refs.editor]?.name ?? tr('link.editor') });
}

/** A link to a project file in the editor; `content` defaults to the path. */
export function fileLink(rel, line, content, label) {
  const a = h('a', { class: 'ref', 'data-path': rel, 'data-line': line ?? null }, content ?? rel);
  decorate(a, rel, line, label);
  return a;
}

function folderButton(rel, content) {
  const b = h('button', { type: 'button', class: 'ref ref-dir', title: tr('link.folder', { path: `${rel}/` }), 'data-copied': tr('link.copied') }, content);
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(refs.root ? `${refs.root}/${rel}` : rel);
      b.classList.add('copied');
      setTimeout(() => b.classList.remove('copied'), 1200);
    } catch {
      /* clipboard refused: nothing else to do */
    }
  });
  return b;
}

/** Load the project's file list once (names only). */
export function loadRefs() {
  refs.loading ??= (async () => {
    try {
      const r = await api('/tree');
      if (!r.ok) return;
      const t = await r.json();
      refs.files = new Set(t.files);
      refs.dirs = new Set();
      for (const f of t.files) {
        const parts = f.split('/');
        for (let i = 1; i < parts.length; i++) refs.dirs.add(parts.slice(0, i).join('/'));
      }
    } catch {
      /* no links then */
    }
  })();
  return refs.loading;
}

// "app/stores/auth.ts:42", "./stores/auth.ts", "app/stores/" -> a project file or folder (or null).
function classifyPath(raw) {
  let t = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (refs.root && t.toLowerCase().startsWith(`${refs.root.toLowerCase()}/`)) t = t.slice(refs.root.length + 1);
  const m = /^(.*?)(?::(\d+))?(?::\d+)?$/.exec(t);
  const path = m?.[1];
  const line = m?.[2];
  if (!path || /\s/.test(path) || !refs.files) return null;
  if (refs.files.has(path)) return { kind: 'file', path, line };
  const dir = path.replace(/\/$/, '');
  if (refs.dirs.has(dir) && !refs.files.has(dir)) return { kind: 'dir', path: dir };
  if (path.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(path)) {
    // a partial path is fine when it points at exactly one file
    let hit = null;
    for (const f of refs.files) {
      if (f.endsWith(`/${path}`)) {
        if (hit) return null;
        hit = f;
      }
    }
    if (hit) return { kind: 'file', path: hit, line };
  }
  return null;
}

// `ensureReady()`, `RequireUid`, `supabase.auth.get_user(token)` -> the name to look up (or null).
function symbolName(text) {
  const m = /^((?:[A-Za-z_$][\w$]*\.)*)([A-Za-z_$][\w$]*)(\(.*\))?$/.exec(text.trim());
  if (!m || m[2].length < 2) return null;
  // plain lowercase words ("users", "true") are not symbols unless called like functions
  return m[3] || /[a-z][A-Z]|^[A-Z][a-z]|_[a-z]/.test(m[2]) ? m[2] : null;
}

const PATH_IN_TEXT = /(?:\.\/)?(?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?/g;
// svg: an HTML link inside a diagram doesn't show, and its text would be gone
const SKIP = 'svg, a, button, code, pre, input, textarea, select, .tree';

/** Turn the project references inside `root` into editor links (code spans + paths written in its text). */
export async function enhanceRefs(root) {
  if (!root) return;
  await loadRefs();
  if (!refs.files || !refs.root) return;

  // 1. inline code: paths, folders, and symbol candidates
  const pending = [];
  for (const code of root.querySelectorAll('code:not([data-ref])')) {
    if (code.closest('a, button, pre, .tree, .viewer-head, .code-pane figcaption')) continue;
    code.dataset.ref = '1';
    const target = classifyPath(code.textContent);
    if (target?.kind === 'file') code.replaceWith(fileLink(target.path, target.line, code.cloneNode(true)));
    else if (target?.kind === 'dir') code.replaceWith(folderButton(target.path, code.cloneNode(true)));
    else {
      const name = symbolName(code.textContent);
      if (name) pending.push({ code, name });
    }
  }

  // 2. paths written in plain text
  for (const el of [root]) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (!walker.currentNode.parentElement.closest(SKIP)) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue;
      const parts = [];
      let last = 0;
      for (const m of text.matchAll(PATH_IN_TEXT)) {
        const target = classifyPath(m[0]);
        if (target?.kind !== 'file') continue;
        parts.push(text.slice(last, m.index), fileLink(target.path, target.line, m[0]));
        last = m.index + m[0].length;
      }
      if (parts.length) node.replaceWith(...parts, text.slice(last));
    }
  }

  // 3. symbols: ask the server where they are defined (cached for the page)
  const unknown = [...new Set(pending.map((p) => p.name))].filter((n) => !refs.symbols.has(n));
  if (unknown.length) {
    try {
      const r = await api('/resolve', { method: 'POST', body: JSON.stringify({ symbols: unknown.slice(0, 60) }) });
      const j = r.ok ? await r.json() : { symbols: {} };
      for (const n of unknown) refs.symbols.set(n, j.symbols?.[n] ?? null);
    } catch {
      /* leave them as plain code */
    }
  }
  for (const { code, name } of pending) {
    const hit = refs.symbols.get(name);
    if (hit && code.isConnected) code.replaceWith(fileLink(hit.path, hit.line, code.cloneNode(true), `${name} (${hit.path})`));
  }
}

/**
 * The "Linked editor" picker in the top bar. It only shows while the page has something it applies to: a
 * project reference that opens in the editor. References appear at different times (after the file
 * list loads, in deep-dive files, in discussion answers), so the page is watched rather than checked once.
 */
export function wireEditorPicker(select) {
  if (!select) return;
  const pick = select.closest('.editor-pick') ?? select;
  const sync = () => (pick.hidden = !document.querySelector('a.ref[data-path]'));
  const label = select.previousElementSibling;
  label.id = 'editor-label';
  select.setAttribute('aria-labelledby', label.id); // not the whole <label>: the help link is in it
  const dock = withHelp(select.cloneNode(), 'editor', 'editor-dock');
  select.replaceWith(dock);
  dock.firstChild.replaceWith(select);
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      sync();
    });
  }).observe(document.body, { childList: true, subtree: true });
  sync();
  select.replaceChildren(...Object.entries(EDITORS).map(([id, e]) => h('option', { value: id }, e.name)));
  select.value = refs.editor;
  select.addEventListener('change', async () => {
    const editor = select.value;
    setWorkspace({ root: refs.root, editor });
    try {
      await api('/editor', { method: 'POST', body: JSON.stringify({ editor }) });
    } catch {
      /* the choice still applies to this tab */
    }
  });
}
