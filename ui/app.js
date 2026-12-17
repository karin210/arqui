// arqui decision view.
// SECURITY: every string in the request was written by an LLM that read arbitrary code.
// It is rendered with text nodes / textContent ONLY. Never innerHTML, never style attributes
// (the CSP forbids inline styles; use classes or the CSSOM).

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

// ---------- tiny DOM helpers ----------
function h(tag, attrs = {}, ...kids) {
  return build(document.createElement(tag), attrs, kids);
}
function s(tag, attrs = {}, ...kids) {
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
const decisionId = location.pathname.split('/').pop();
const token = new URLSearchParams(location.search).get('t') ?? '';
function api(path = '', init = {}) {
  const headers = { 'x-arqui-token': token };
  if (init.body) headers['content-type'] = 'application/json';
  return fetch(`/api/decisions/${decisionId}${path}`, { ...init, headers });
}

// ---------- state ----------
const POLL_MS = 2000;
const state = {
  // from the server snapshot
  req: null,
  version: -1,
  status: 'pending',
  agentWaiting: false,
  deadline: null,
  threads: [],
  revisions: [],
  questionsAsked: 0,
  maxQuestions: 12,
  maxTopics: 8,
  // local UI state
  selected: null, // option id
  view: null, // topology tab key
  showDropped: true, // draw connections that exist today but not in the option
  closed: false,
  timers: [],
  panelOpen: false,
  activeTopic: null, // thread id, or 'new'
  seen: new Map(), // thread id -> agent messages already seen
  drafts: new Map(), // tab -> { topic, msg }
  sending: false,
};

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
  wirePanel();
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
}

/** Apply a server snapshot; only the parts that changed are re-rendered. */
function applySnapshot(data) {
  const first = state.req === null;
  const revisions = data.revisions ?? [];
  const requestChanged = first || revisions.length !== state.revisions.length;
  Object.assign(state, {
    version: data.version ?? 0,
    status: data.status ?? 'pending',
    agentWaiting: data.agentWaiting ?? true,
    deadline: data.deadline ?? null,
    threads: data.threads ?? [],
    revisions,
    questionsAsked: data.questionsAsked ?? 0,
    maxQuestions: data.maxQuestions ?? 12,
    maxTopics: data.maxTopics ?? 8,
    req: data.request,
  });
  if (first) renderIntro();
  if (requestChanged) renderDecision();
  renderPanel();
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
  renderMatrix();
  renderTopologyTabs();
  applySelection();
}

// ---------- markdown (safe subset: headings, lists, paragraphs, **bold**, `code`) ----------
function markdown(src) {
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
function inline(text) {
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
    h('div', { class: 'rec-head' }, 'The agent recommends ', h('strong', {}, opt?.name ?? rec.optionId)),
    h('p', {}, rec.rationale)
  );
  box.hidden = false;
}

// ---------- option cards ----------
const LEVEL = {
  effort: { low: 'good', medium: 'mid', high: 'bad' },
  risk: { low: 'good', medium: 'mid', high: 'bad' },
  reversibility: { easy: 'good', moderate: 'mid', hard: 'bad' },
};

function renderOptions() {
  const { options, recommendation } = state.req;
  $('maxkey').textContent = String(Math.min(options.length, 9));
  $('options').replaceChildren(
    ...options.map((o, i) => {
      const fitPct = fit(o);
      const fill = h('span', { class: 'fit-fill' });
      const card = h(
        'article',
        {
          class: 'card',
          role: 'radio',
          tabindex: i === 0 ? '0' : '-1',
          'aria-checked': 'false',
          'data-id': o.id,
          onclick: () => select(o.id),
          onkeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              select(o.id);
            } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
              e.preventDefault();
              focusCard(i + 1);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
              e.preventDefault();
              focusCard(i - 1);
            }
          },
        },
        h(
          'div',
          { class: 'card-top' },
          h('span', { class: 'radio', 'aria-hidden': 'true' }),
          h('h3', {}, o.name),
          revisionTag(o),
          recommendation?.optionId === o.id ? h('span', { class: 'tag-rec' }, 'Recommended') : null,
          i < 9 ? h('kbd', { class: 'card-key', 'aria-hidden': 'true' }, String(i + 1)) : null
        ),
        h('p', { class: 'summary' }, o.summary),
        h(
          'div',
          { class: 'badges' },
          badge('Effort', o.effort, LEVEL.effort),
          badge('Risk', o.risk, LEVEL.risk),
          badge('Reversibility', o.reversibility, LEVEL.reversibility)
        ),
        fitPct == null
          ? null
          : h(
              'div',
              { class: 'fit', title: 'Weighted score across the comparison criteria' },
              'Weighted fit',
              h('span', { class: 'fit-track' }, fill),
              h('span', { class: 'fit-val' }, `${fitPct}%`)
            ),
        h(
          'div',
          { class: 'pc' },
          h('div', { class: 'pros' }, h('h4', {}, 'Pros'), h('ul', {}, o.pros.map((p) => h('li', {}, p)))),
          h('div', { class: 'cons' }, h('h4', {}, 'Cons'), h('ul', {}, o.cons.map((c) => h('li', {}, c))))
        )
      );
      // width via CSSOM (allowed by the CSP, unlike style="" attributes); next frame so it animates
      if (fitPct != null) requestAnimationFrame(() => (fill.style.width = `${fitPct}%`));
      return card;
    })
  );
}

function badge(label, value, map) {
  return h('span', { class: `badge lv-${map[value] ?? 'mid'}` }, `${label} `, h('b', {}, value));
}

function focusCard(i) {
  const cards = [...document.querySelectorAll('.card')];
  const card = cards[(i + cards.length) % cards.length];
  card?.focus();
}

function select(id) {
  if (state.closed || !optionById(id)) return;
  state.selected = id;
  applySelection();
  if (optionById(id).topology) showView(id);
  else renderTopologyTabs(); // refresh the "selected" dot on tabs
}

// Re-apply the selection to freshly rendered cards/matrix (after a revision, too).
function applySelection() {
  const id = state.selected && optionById(state.selected) ? state.selected : null;
  state.selected = id;
  const cards = [...document.querySelectorAll('.card')];
  cards.forEach((card, i) => {
    const on = card.dataset.id === id;
    card.setAttribute('aria-checked', String(on));
    card.tabIndex = on || (!id && i === 0) ? 0 : -1;
  });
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
function fit(option) {
  const criteria = state.req.criteria;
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
        h('td', {}, h('span', { class: 'weight', title: `Importance ${c.weight} of 5`, 'aria-label': `Importance ${c.weight} of 5` }, '●'.repeat(c.weight) + '○'.repeat(5 - c.weight))),
        options.map((o, i) => {
          const sc = scores[i];
          if (!sc) return h('td', { 'data-col': o.id }, h('span', { class: 'na' }, '–'));
          return h(
            'td',
            { 'data-col': o.id, class: sc.score === best && best > 0 ? 'best' : null },
            h('span', { class: `score s${sc.score}`, 'aria-label': `${sc.score} of 5` }, String(sc.score)),
            sc.note ? h('span', { class: 'note' }, sc.note) : null
          );
        })
      );
    })
  );
  const fits = options.map(fit);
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
  $('matrix').replaceChildren(head, body, foot);
  block.hidden = false;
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
          onclick: () => showView(v.key),
        },
        v.key === state.selected ? h('span', { class: 'tab-sel', 'aria-label': 'your choice' }) : null,
        v.label
      )
    )
  );
  const view = views.find((v) => v.key === state.view);
  const base = view.isToday ? null : state.req.currentTopology ?? null;
  const { svg, diff } = diagram(view.topo, base, !!view.isToday);
  $('topo').replaceChildren(svg);
  $('topo-diff').textContent = diff;
  block.hidden = false;
}

function showView(key) {
  state.view = key;
  renderTopologyTabs();
}

const NODE_W = 178;
const NODE_H = 56;
const H_GAP = 40;
const V_GAP = 78;
const PAD = 28;

function diagram(topo, base, isToday) {
  const nodes = topo.nodes.map((n) => ({ ...n, change: isToday ? 'unchanged' : n.change ?? 'unchanged' }));
  const ids = new Set(nodes.map((n) => n.id));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const key = (e) => `${e.from}\u2192${e.to}`;

  // Diff edges against today's topology (edges carry no `change` flag; we derive it).
  let edges = topo.edges.map((e) => ({ ...e, status: 'same' }));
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
  const visible = edges.filter((e) => e.status !== 'removed' || (state.showDropped && !e.implied));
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
      s('title', {}, `${n.label} (${n.kind}${n.change !== 'unchanged' ? `, ${n.change}` : ''})`),
      s('rect', { x: p.x, y: p.y, width: NODE_W, height: NODE_H, rx: n.kind === 'external' ? 22 : 9 }),
      s('text', { x: cx, y: p.y + 16, 'text-anchor': 'middle', class: 'kind' }, n.kind.toUpperCase()),
      lines.map((l, i) => s('text', { x: cx, y: textY[i], 'text-anchor': 'middle', class: 'label' }, l)),
      MARK[n.change] ? s('text', { x: p.x + NODE_W - 12, y: p.y + 17, 'text-anchor': 'middle', class: 'mark' }, MARK[n.change]) : null
    );
  });

  const extraRight = visible.some((e) => !(layerOf.get(e.to) > layerOf.get(e.from))) ? 60 : 0;
  const w = width + extraRight;
  const svg = s(
    'svg',
    { class: 'diagram', viewBox: `0 0 ${w} ${height}`, width: w, height, role: 'img', 'aria-label': 'Architecture diagram' },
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
    if (count('added')) parts.push(`${count('added')} added`);
    if (count('modified')) parts.push(`${count('modified')} modified`);
    if (count('removed')) parts.push(`${count('removed')} removed`);
    const ea = edges.filter((e) => e.status === 'added').length;
    const er = edges.filter((e) => e.status === 'removed').length;
    if (base && (ea || er)) parts.push(`${ea} new / ${er} dropped connections`);
    diff = parts.length ? `vs today: ${parts.join(' · ')}` : 'No structural change vs today';
  }
  return { svg, diff };
}

// Layered layout: break cycles (DFS), rank by longest path, then reduce crossings with
// a few barycenter sweeps. Good enough for <= 30 nodes; no dependency needed.
function layout(nodes, edges) {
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
    if (r.ok) return kind === 'submit' ? showDone() : showDismissed();
    if (r.status === 409) return showClosed(j.status);
    if (r.status === 404) return showClosed('expired');
    throw new Error(j.error ?? `HTTP ${r.status}`);
  } catch (e) {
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
      document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.focus();
    }
  });
}

// ---------- status pill & polling ----------
function renderStatus() {
  const el = $('timer');
  if (state.closed) {
    el.textContent = '';
    return;
  }
  const researching = !state.agentWaiting && state.threads.some((t) => t.state !== 'answered');
  if (researching) {
    el.className = 'timer busy';
    el.textContent = 'Agent is answering…';
  } else if (state.agentWaiting && state.deadline) {
    const left = state.deadline - Date.now();
    const m = Math.max(0, Math.floor(left / 60000));
    const sec = Math.max(0, Math.floor((left % 60000) / 1000));
    el.className = left < 60000 ? 'timer warn' : 'timer';
    el.textContent = `Agent waiting · ${m}:${String(sec).padStart(2, '0')} left`;
  } else if (state.agentWaiting) {
    el.className = 'timer';
    el.textContent = 'Agent waiting for you';
  } else {
    el.className = 'timer';
    el.textContent = 'Agent is working…';
  }
}

async function refresh() {
  const r = await api();
  if (r.status === 404) return showClosed('expired');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  if (data.version !== state.version) applySnapshot(data);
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
        if (++failures >= 3) showClosed('expired'); // the MCP process (and its server) is gone
      }
    }, POLL_MS)
  );
}

// ---------- discussion panel ----------
function wirePanel() {
  $('disc-btn').hidden = false;
  $('disc-btn').addEventListener('click', () => openPanel(true));
  $('panel-close').addEventListener('click', () => {
    openPanel(false);
    $('disc-btn').focus();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.panelOpen) {
      openPanel(false);
      $('disc-btn').focus();
    }
  });
  $('composer').addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage();
  });
  $('msg').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      sendMessage();
    }
  });
  // Keep the floating button just above the decision bar, whatever its height.
  const syncBarHeight = () => document.documentElement.style.setProperty('--bar-h', `${$('bar').offsetHeight}px`);
  new ResizeObserver(syncBarHeight).observe($('bar'));
  syncBarHeight();
}

function openPanel(open) {
  state.panelOpen = open;
  $('panel').hidden = !open;
  $('disc-btn').hidden = open;
  $('disc-btn').setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('panel-open', open);
  if (!open) return;
  if (!state.activeTopic || (state.activeTopic !== 'new' && !threadById(state.activeTopic))) {
    state.activeTopic = state.threads.at(-1)?.id ?? 'new';
  }
  renderPanel({ scrollToEnd: true });
  focusComposer();
}

function switchTopic(key) {
  if (key === state.activeTopic) return;
  state.drafts.set(state.activeTopic, { topic: $('topic').value, msg: $('msg').value });
  state.activeTopic = key;
  const draft = state.drafts.get(key) ?? { topic: '', msg: '' };
  $('topic').value = draft.topic;
  $('msg').value = draft.msg;
  $('composer-error').hidden = true;
  renderPanel({ scrollToEnd: true });
  focusComposer();
}

function focusComposer() {
  if (state.closed) return;
  (state.activeTopic === 'new' && !$('topic').value ? $('topic') : $('msg')).focus();
}

const agentCount = (t) => t.messages.filter((m) => m.from === 'agent').length;
const unread = (t) => agentCount(t) - (state.seen.get(t.id) ?? 0);
const threadById = (id) => state.threads.find((t) => t.id === id);

function renderPanel({ scrollToEnd = false } = {}) {
  // the active topic may have disappeared (its only message was cancelled before delivery)
  if (state.activeTopic && state.activeTopic !== 'new' && !threadById(state.activeTopic)) state.activeTopic = 'new';
  const active = threadById(state.activeTopic);
  if (state.panelOpen && active) state.seen.set(active.id, agentCount(active));

  const total = state.threads.reduce((n, t) => n + Math.max(0, unread(t)), 0);
  $('disc-badge').textContent = String(total);
  $('disc-badge').hidden = total === 0;
  $('disc-btn').classList.toggle('has-unread', total > 0);
  if (!state.panelOpen) return;

  // tabs: one per topic, plus "New topic"
  $('panel-tabs').replaceChildren(
    ...state.threads.map((t) =>
      h(
        'button',
        { type: 'button', class: 'ptab', role: 'tab', 'aria-selected': String(t.id === state.activeTopic), title: t.topic, onclick: () => switchTopic(t.id) },
        t.state !== 'answered'
          ? h('span', { class: 'pdot busy', 'aria-label': 'waiting for the agent' })
          : unread(t) > 0
            ? h('span', { class: 'pdot unread', 'aria-label': 'new answer' })
            : null,
        h('span', { class: 'ptab-label' }, t.topic)
      )
    ),
    h(
      'button',
      { type: 'button', class: 'ptab ptab-new', role: 'tab', 'aria-selected': String(state.activeTopic === 'new'), onclick: () => switchTopic('new') },
      '+ New topic'
    )
  );

  // body: the active thread, or the new-topic intro
  const body = $('panel-body');
  const nearEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
  const prevTop = body.scrollTop;
  body.replaceChildren(active ? threadView(active) : newTopicView());
  body.scrollTop = scrollToEnd || nearEnd ? body.scrollHeight : prevTop;

  renderComposer();
}

function threadView(t) {
  // Developer messages after the agent's last answer (and not cancelled) can still be cancelled.
  const lastAgent = t.messages.map((m) => m.from).lastIndexOf('agent');
  const cancellable = (m, i) => !state.closed && m.from === 'developer' && !m.withdrawn && i > lastAgent;
  const items = t.messages.map((m, i) => ({ at: m.at, ord: i, el: messageEl(m, cancellable(m, i) ? t : null) }));
  state.revisions.forEach((r, j) => {
    if (r.threadIds.includes(t.id)) items.push({ at: r.at, ord: 1e6 + j, el: revisionNote(r) });
  });
  items.sort((a, b) => a.at - b.at || a.ord - b.ord);

  let status = null;
  if (t.state === 'answering')
    status = h('div', { class: 'typing' }, h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), 'Agent is looking into it…');
  else if (t.state === 'queued')
    status = h('div', { class: 'queued' }, 'Queued: the agent gets it as soon as it finishes its current answer.');

  return h(
    'div',
    { class: 'thread' },
    h('h3', { class: 'thread-title' }, t.topic, t.topicAuto ? h('span', { class: 'auto-topic', title: 'Named from your question; the agent may give it a better title' }, 'auto-named') : null),
    items.map((x) => x.el),
    status
  );
}

// `cancelIn`: the thread, when this message can still be cancelled.
function messageEl(m, cancelIn = null) {
  const time = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (m.from === 'developer')
    return h(
      'div',
      { class: `msg dev${m.withdrawn ? ' withdrawn' : ''}` },
      h('div', { class: 'msg-meta' }, m.withdrawn ? `You · ${time} · cancelled` : `You · ${time}`),
      h('div', { class: 'msg-body plain' }, m.text),
      cancelIn
        ? h(
            'div',
            { class: 'msg-actions' },
            h(
              'button',
              {
                type: 'button',
                class: 'linkbtn',
                title: m.delivered ? 'The agent already has it: its answer will be discarded' : 'Not sent to the agent yet: it is removed and you can edit it',
                onclick: (e) => withdraw(cancelIn, m, e.currentTarget),
              },
              'Cancel'
            )
          )
        : null
    );
  return h('div', { class: 'msg agent' }, h('div', { class: 'msg-meta' }, `Agent · ${time}`), h('div', { class: 'msg-body prose' }, markdown(m.text)));
}

async function withdraw(t, m, btn) {
  if (state.closed) return;
  btn.disabled = true;
  btn.textContent = 'Cancelling…';
  const err = $('composer-error');
  err.hidden = true;
  try {
    const r = await api('/withdraw', { method: 'POST', body: JSON.stringify({ threadId: t.id, messageId: m.id }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 404) return showClosed('expired');
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    // Not delivered yet: it is gone, so give the text back for editing (unless the user is typing).
    if (j.removed) {
      const target = j.threadRemoved ? 'new' : t.id;
      if (state.activeTopic !== target) switchTopic(target);
      if (!$('msg').value.trim()) {
        $('msg').value = j.text;
        if (j.threadRemoved && !t.topicAuto) $('topic').value = t.topic;
      }
    }
    await refresh();
    renderPanel();
    focusComposer();
  } catch (e) {
    err.textContent = `Could not cancel: ${e.message ?? e}`;
    err.hidden = false;
    btn.disabled = false;
    btn.textContent = 'Cancel';
  }
}

function revisionNote(r) {
  const name = (id) => optionById(id)?.name ?? id;
  const parts = [
    ...r.added.map((id) => `added option “${name(id)}”`),
    ...r.updated.map((id) => `updated “${name(id)}”`),
    r.recommendationChanged ? 'changed its recommendation' : null,
  ].filter(Boolean);
  return h('div', { class: 'sysnote' }, `The agent ${parts.join(', ')}.`);
}

function newTopicView() {
  const opts = state.req.options;
  const examples = [
    opts[1] && { topic: `Impact of ${opts[1].name}`, msg: `What exactly would change in our code if we chose “${opts[1].name}”?` },
    opts[0] && { topic: `Risks of ${opts[0].name}`, msg: `What risks of “${opts[0].name}” are not listed yet?` },
    { topic: 'Alternatives', msg: 'Is there an alternative we are missing?' },
  ].filter(Boolean);
  return h(
    'div',
    { class: 'new-topic' },
    h('h3', {}, 'Start a topic'),
    h('p', {}, 'Each topic is its own thread. Ask anything about the options; the agent can read your code before answering, and may update the options if the answer changes them.'),
    state.closed
      ? null
      : h(
          'div',
          { class: 'examples' },
          examples.map((ex) =>
            h(
              'button',
              {
                type: 'button',
                class: 'example',
                onclick: () => {
                  $('topic').value = ex.topic;
                  $('msg').value = ex.msg;
                  $('msg').focus();
                },
              },
              ex.msg
            )
          )
        )
  );
}

function renderComposer() {
  const isNew = state.activeTopic === 'new';
  const left = state.maxQuestions - state.questionsAsked;
  const topicsFull = isNew && state.threads.length >= state.maxTopics;
  const blocked = state.closed || left <= 0 || topicsFull;
  $('topic').hidden = !isNew;
  $('msg').placeholder = isNew ? 'Your question…' : 'Reply or ask a follow-up…';
  $('send').textContent = state.sending ? 'Sending…' : isNew ? 'Start topic' : 'Send';
  for (const el of [$('topic'), $('msg'), $('send')]) el.disabled = blocked || state.sending;
  $('quota').textContent = state.closed
    ? 'This decision is closed.'
    : left <= 0
      ? 'Question limit reached. Decide, or choose Not now.'
      : topicsFull
        ? `Topic limit reached (${state.maxTopics}). Continue in an existing topic.`
        : `${left} of ${state.maxQuestions} questions left · Ctrl+Enter to send`;
}

async function sendMessage() {
  if (state.closed || state.sending) return;
  const isNew = state.activeTopic === 'new';
  const topic = $('topic').value.trim();
  const text = $('msg').value.trim();
  const err = $('composer-error');
  if (!text) {
    err.textContent = isNew ? 'Write your question (the topic is optional).' : 'Write a message first.';
    err.hidden = false;
    return;
  }
  err.hidden = true;
  state.sending = true;
  renderComposer();
  try {
    const r = await api('/messages', { method: 'POST', body: JSON.stringify(isNew ? (topic ? { topic, text } : { text }) : { threadId: state.activeTopic, text }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 409) return showClosed(j.status);
    if (r.status === 404) return showClosed('expired');
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
    state.drafts.delete(state.activeTopic);
    $('topic').value = '';
    $('msg').value = '';
    state.activeTopic = j.threadId;
    await refresh();
    renderPanel({ scrollToEnd: true });
  } catch (e) {
    err.textContent = `Could not send: ${e.message ?? e}`;
    err.hidden = false;
  } finally {
    state.sending = false;
    renderComposer();
    if (!state.closed) $('msg').focus();
  }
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
      btn.disabled = false;
      $('stop-label').textContent = 'Stop task';
      showBanner('err', 'Could not stop the task.', String(e.message ?? e));
    }
  });
}

function showStopped() {
  close();
  showBanner('warn', 'Task stopped.', 'The agent was told to stop working on this task and end its turn. You can close this tab.');
}

// ---------- end states ----------
function close() {
  state.closed = true;
  document.body.classList.add('closed');
  state.timers.forEach(clearInterval);
  $('bar').hidden = true;
  $('stop-btn').hidden = true;
  $('timer').textContent = '';
  for (const card of document.querySelectorAll('.card')) card.tabIndex = -1;
  renderComposer(); // the discussion stays readable, but read-only
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showDone() {
  const opt = optionById(state.selected);
  close();
  showBanner('ok', `Decision recorded: ${opt?.name ?? state.selected}`, 'The agent has your choice and will continue. You can close this tab.');
}

function showDismissed() {
  close();
  showBanner('warn', 'No decision recorded.', 'The agent knows you skipped this and should ask you in chat. You can close this tab.');
}

const CLOSED = {
  decided: ['This decision was already made.', 'Possibly from another tab. The agent has the answer.'],
  cancelled: ['This decision was dismissed.', 'No option was recorded.'],
  stopped: ['This task was stopped.', 'The agent was told to stop working on it.'],
  timeout: ['The agent stopped waiting.', 'It timed out before a choice was made. Ask it again to reopen the decision.'],
  aborted: ['The agent cancelled this request.', 'Nothing was recorded.'],
  expired: ['This decision is no longer available.', 'It expired, or the agent session that opened it has ended.'],
};
function showClosed(status) {
  close();
  const [title, detail] = CLOSED[status] ?? CLOSED.expired;
  showBanner(status === 'decided' ? 'ok' : 'warn', title, detail);
  if (!state.req) $('title').textContent = 'Decision unavailable';
}

function showBanner(kind, title, detail) {
  const b = $('banner');
  b.className = `banner ${kind}`;
  b.replaceChildren(title, detail ? h('small', {}, detail) : null);
  b.hidden = false;
}

function optionById(id) {
  return state.req?.options.find((o) => o.id === id);
}
