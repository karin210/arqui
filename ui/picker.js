// arqui context picker: the discussion panel's "point at something" button. It works like the
// browser inspector's element picker: hover highlights the element under the pointer (margin,
// border, padding and content boxes, and a tag · size label), a bar at the bottom shows its path
// as breadcrumbs, and the keys walk the tree as in the Elements panel (← parent, → first child,
// ↑ ↓ previous / next node). A click, Enter or a breadcrumb adds it; dragging over text adds the
// selected text instead. What is added is a line the agent can place: where on the page (section,
// block, tab, table row and column, diagram node) and what it says.
// SECURITY: the page text is LLM-written: it is only read (textContent) and shown with text nodes.
import { h } from './shared.js';

const MAX_QUOTE = 300;
let active = null; // the running picker, if any

export const isPicking = () => !!active;
export const stopPicking = () => active?.stop(null);

/**
 * Start picking. `onDone(text)` gets the context line, or null when cancelled.
 * @param {{ exclude: Element[], onDone: (text: string | null) => void }} o
 */
export function startPicking({ exclude, onDone }) {
  if (active) active.stop(null);
  const ui = buildUi();
  const own = (n) => n instanceof Node && (ui.root.contains(n) || exclude.some((x) => x.contains(n)));
  let cur = null;
  let trail = null; // the deepest element of the current path: walking up keeps it in the breadcrumbs
  let pointer = null; // last pointer position, to re-pick under it after a scroll
  let dragging = false;
  let hoverCrumb = null; // a breadcrumb under the pointer previews its element

  const pickable = (n) =>
    n instanceof Element && n !== document.documentElement && document.body.contains(n) && !own(n) && !/^(script|style|title|defs|desc)$/i.test(n.localName) && n.getClientRects().length > 0;

  function set(el) {
    if (!el || el === cur) return void draw();
    cur = el;
    if (!trail || !el.contains(trail)) trail = el;
    draw();
    crumbs();
  }

  function draw() {
    const el = hoverCrumb ?? cur;
    ui.box.hidden = ui.tip.hidden = !el || dragging;
    if (!el || dragging) return;
    boxes(el, ui);
    tip(el, ui);
  }

  // ---------- breadcrumbs: the path from <body> to the element, as in the Elements panel ----------
  function crumbs() {
    const path = [];
    for (let n = trail; n && n !== document.documentElement; n = n.parentElement) path.unshift(n);
    const deeper = (n) => n !== cur && cur?.contains(n);
    ui.path.replaceChildren(
      ...path.map((n) =>
        h(
          'button',
          {
            type: 'button',
            class: `pick-crumb${n === cur ? ' is-current' : ''}${deeper(n) ? ' is-deeper' : ''}`,
            title: 'Add this element',
            onpointerenter: () => ((hoverCrumb = n), draw()),
            onpointerleave: () => ((hoverCrumb = null), draw()),
            onclick: () => finish(n),
          },
          tagLabel(n)
        )
      )
    );
    ui.path.querySelector('.is-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    ui.what.textContent = cur ? describe(cur).where || 'Page' : 'Hover the page, or press ↓';
  }

  // ---------- keys: the Elements panel's tree navigation ----------
  // → goes back down the breadcrumbs first, as the Elements panel re-expands the path you came up.
  const firstChild = (n) => [...n.children].find((c) => pickable(c) && c.contains(trail)) ?? [...n.children].find(pickable);
  const prevNode = (n) => {
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (pickable(s)) return s;
    return parentOf(n);
  };
  const nextNode = (n) => {
    for (let a = n; a && a !== document.body; a = a.parentElement)
      for (let s = a.nextElementSibling; s; s = s.nextElementSibling) if (pickable(s)) return s;
    return null;
  };
  const parentOf = (n) => (n.parentElement && n.parentElement !== document.documentElement ? n.parentElement : null);

  function onKey(e) {
    const go = { ArrowLeft: parentOf, ArrowRight: firstChild, ArrowUp: prevNode, ArrowDown: nextNode }[e.key];
    if (!go && e.key !== 'Enter' && e.key !== 'Escape') return;
    if (e.key !== 'Escape' && e.target instanceof Element && e.target.matches('input, textarea, select')) return;
    e.preventDefault();
    e.stopPropagation(); // Esc must not close the panel, arrows must not move the page or the panel
    if (e.key === 'Escape') return stop(null);
    if (e.key === 'Enter') return cur && finish(cur);
    if (!cur) return set(document.querySelector('main') ?? document.body);
    const next = go(cur);
    if (next) {
      hoverCrumb = null;
      set(next);
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  // ---------- pointer: hover picks, click adds; the page's own handlers never see these ----------
  function onMove(e) {
    if (own(e.target)) return;
    pointer = { x: e.clientX, y: e.clientY };
    dragging = (e.buttons & 1) === 1;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && !own(el)) set(el);
    else draw();
  }
  function onDown(e) {
    // Back in the panel (to type, say): picking ends. The panel's own button toggles it itself.
    if (exclude.some((x) => x.contains(e.target))) return void (e.target.closest?.('[data-pick-toggle]') || stop(null));
    if (own(e.target)) return;
    e.stopPropagation(); // no option selection, diagram panning... but text can still be selected
  }
  function onClick(e) {
    if (own(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    const sel = getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString() : '';
    if (text.trim()) {
      const anchor = sel.getRangeAt(0).commonAncestorContainer;
      sel.removeAllRanges();
      return finish(anchor instanceof Element ? anchor : anchor.parentElement, text);
    }
    const el = document.elementFromPoint(e.clientX, e.clientY);
    finish(el && !own(el) ? el : cur);
  }
  const block = (e) => !own(e.target) && (e.preventDefault(), e.stopPropagation());
  const redraw = () => draw();
  // The page moved under a still pointer: what is under it now, as the inspector does.
  const onScroll = () => {
    const el = pointer && !hoverCrumb && !dragging ? document.elementFromPoint(pointer.x, pointer.y) : null;
    if (el && !own(el)) set(el);
    else draw();
  };

  const listeners = [
    ['keydown', onKey],
    ['pointermove', onMove],
    ['pointerdown', onDown],
    ['mousedown', onDown],
    ['click', onClick],
    ['auxclick', block],
    ['dblclick', block],
    ['contextmenu', block],
    ['submit', block],
    ['scroll', onScroll],
    ['resize', redraw],
  ];
  for (const [t, f] of listeners) window.addEventListener(t, f, { capture: true });
  document.documentElement.classList.add('picking');
  ui.cancel.addEventListener('click', () => stop(null));

  function finish(el, selected) {
    if (!el) return;
    stop(context(el, selected));
  }

  function stop(result) {
    if (active !== api) return;
    active = null;
    for (const [t, f] of listeners) window.removeEventListener(t, f, { capture: true });
    document.documentElement.classList.remove('picking');
    ui.root.remove();
    onDone(result);
  }

  const api = { stop };
  active = api;
  document.body.append(ui.root);
  crumbs();
  draw();
  return api;
}

// ---------- the overlay ----------
function buildUi() {
  const layer = (cls) => h('div', { class: `pick-${cls}` });
  const margin = layer('margin');
  const border = layer('border');
  const padding = layer('padding');
  const content = layer('content');
  const box = h('div', { class: 'pick-box', 'aria-hidden': 'true', hidden: true }, margin, border, padding, content);
  const tip = h('div', { class: 'pick-tip', 'aria-hidden': 'true', hidden: true });
  const path = h('nav', { class: 'pick-path', 'aria-label': 'Element path' });
  const what = h('p', { class: 'pick-what', 'aria-live': 'polite' });
  const cancel = h('button', { type: 'button', class: 'btn btn-ghost pick-cancel' }, 'Cancel');
  const bar = h(
    'div',
    { class: 'pick-bar', role: 'dialog', 'aria-label': 'Pick an element to add to your message' },
    h('div', { class: 'pick-row' }, h('p', { class: 'pick-title' }, 'Point at what you mean'), what, cancel),
    path,
    h(
      'p',
      { class: 'pick-keys' },
      'Click to add it, or drag over text to add just that · ',
      h('kbd', {}, '←'), ' parent ', h('kbd', {}, '→'), ' child ', h('kbd', {}, '↑'), h('kbd', {}, '↓'), ' previous / next · ',
      h('kbd', {}, 'Enter'), ' add · ', h('kbd', {}, 'Esc'), ' cancel'
    )
  );
  return { root: h('div', { class: 'picker' }, box, tip, bar), box, margin, border, padding, content, tip, path, what, cancel };
}

// The four boxes of the inspector's highlight. Sizes go through the CSSOM (the CSP).
function boxes(el, ui) {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const px = (p) => parseFloat(cs.getPropertyValue(p)) || 0;
  const side = (p) => ({ t: px(`${p}-top${p === 'border' ? '-width' : ''}`), r: px(`${p}-right${p === 'border' ? '-width' : ''}`), b: px(`${p}-bottom${p === 'border' ? '-width' : ''}`), l: px(`${p}-left${p === 'border' ? '-width' : ''}`) });
  const isSvg = el instanceof SVGElement && el.localName !== 'svg';
  const m = isSvg ? { t: 0, r: 0, b: 0, l: 0 } : side('margin');
  const bd = isSvg ? { t: 0, r: 0, b: 0, l: 0 } : side('border');
  const pd = isSvg ? { t: 0, r: 0, b: 0, l: 0 } : side('padding');
  const place = (n, x, y, w, ht) => {
    n.style.left = `${x}px`;
    n.style.top = `${y}px`;
    n.style.width = `${Math.max(0, w)}px`;
    n.style.height = `${Math.max(0, ht)}px`;
  };
  place(ui.margin, r.left - m.l, r.top - m.t, r.width + m.l + m.r, r.height + m.t + m.b);
  place(ui.border, r.left, r.top, r.width, r.height);
  place(ui.padding, r.left + bd.l, r.top + bd.t, r.width - bd.l - bd.r, r.height - bd.t - bd.b);
  place(ui.content, r.left + bd.l + pd.l, r.top + bd.t + pd.t, r.width - bd.l - bd.r - pd.l - pd.r, r.height - bd.t - bd.b - pd.t - pd.b);
}

// The label above (or below) the element: tag#id.class, its size, and where it is on the page.
function tip(el, ui) {
  const r = el.getBoundingClientRect();
  const { where } = describe(el);
  ui.tip.replaceChildren(
    h('span', { class: 'pick-tip-tag' }, tagLabel(el, true)),
    h('span', { class: 'pick-tip-size' }, `${round(r.width)} × ${round(r.height)}`),
    where ? h('span', { class: 'pick-tip-where' }, where) : null
  );
  const tw = ui.tip.offsetWidth;
  const th = ui.tip.offsetHeight;
  const below = r.top - th - 8 < 0;
  ui.tip.style.left = `${Math.min(Math.max(4, r.left), innerWidth - tw - 4)}px`;
  ui.tip.style.top = `${below ? Math.min(r.bottom + 8, innerHeight - th - 4) : r.top - th - 8}px`;
}

const round = (n) => Math.round(n * 100) / 100;

function tagLabel(el, long = false) {
  const cls = [...el.classList].filter((c) => !c.startsWith('pick-'));
  return h(
    'span',
    { class: 'pick-tag' },
    h('span', { class: 'pick-t-name' }, el.localName),
    el.id ? h('span', { class: 'pick-t-id' }, `#${el.id}`) : null,
    cls.length ? h('span', { class: 'pick-t-cls' }, `.${cls.slice(0, long ? 4 : 2).join('.')}${cls.length > (long ? 4 : 2) ? '…' : ''}`) : null
  );
}

// ---------- what gets added to the message ----------
const squash = (t) => (t ?? '').replace(/\s+/g, ' ').trim();
const clip = (t, n = MAX_QUOTE) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
// SVG text without the <title> tooltips (a diagram node's title is in `describe` already).
const textOf = (el) =>
  squash(el instanceof HTMLElement ? el.innerText : el?.localName === 'text' ? el.textContent : [...(el?.querySelectorAll('text') ?? [])].map((t) => t.textContent).join(' '));
const q = (t) => `“${clip(t, 80)}”`;

/** Where on the page an element is, in the words of the page: section › block › tab › row... */
export function describe(el) {
  const parts = [];
  const add = (p) => p && !parts.includes(p) && parts.push(p);
  if (document.body.classList.contains('dive-page')) add(`Deep dive ${q(textOf(document.getElementById('title')))}`);

  const card = el.closest('.card');
  const section = el.closest('section.block, .benefits-block');
  if (card) add(`Option ${q(textOf(card.querySelector('.card-top h3')))}`);
  else if (el.closest('#rec')) add('Agent recommendation');
  else if (el.closest('.intro')) add('Introduction');
  else if (el.closest('.topbar')) add('Top bar');
  else if (el.closest('.bar')) add('Decision bar');
  else if (el.closest('.toc')) add('Table of contents');
  if (section && !card) add(textOf(section.querySelector('h2')));

  const blk = el.closest('.dblock');
  if (blk) add(textOf(blk.querySelector(':scope > .dblock-h')));
  // Headings inside it (a card's "Pros", a deep-dive block's own titles), outermost first.
  const top = card ?? blk ?? section;
  if (top) {
    const heads = [];
    for (let n = el; n && n !== top; n = n.parentElement) {
      const hd = n.querySelector?.(':scope > h3, :scope > h4, :scope > header > h3, :scope > header > h4');
      if (hd && hd !== el) heads.unshift(squash(hd.textContent)); // as written, not as styled (uppercase)
    }
    heads.forEach(add);
  }
  const tabbed = el.closest('.tabbed');
  const tab = tabbed?.querySelector('[role="tab"][aria-selected="true"]');
  if (tab && !el.closest('[role="tablist"]')) add(`tab ${q(textOf(tab))}`);

  // A table: the row and the column, as their headers name them.
  const cell = el.closest('td, th');
  const row = el.closest('tr');
  if (row) {
    const label = row.querySelector('th[scope="row"]') ?? row.cells[0];
    if (label && label !== cell) add(`row ${q(textOf(label))}`);
    if (cell) {
      const head = cell.closest('table')?.tHead?.rows;
      const col = head?.[head.length - 1]?.cells[cell.cellIndex];
      if (col && col !== cell && !cell.closest('thead') && textOf(col)) add(`column ${q(textOf(col))}`);
    }
  }

  // A diagram: the node (its tooltip names it fully), else the diagram itself.
  const titled = el.closest('svg') ? [...ancestors(el)].find((a) => a.querySelector(':scope > title')) : null;
  if (titled && titled.localName !== 'svg') add(`node ${q(squash(titled.querySelector(':scope > title').textContent))}`);
  else if (el.closest('svg.diagram')) add(el.closest('svg.diagram').getAttribute('aria-label') || 'diagram');

  return { where: parts.join(' › ') };
}

function* ancestors(el) {
  for (let n = el; n && n.localName !== 'svg'; n = n.parentElement) yield n;
  if (el.closest('svg')) yield el.closest('svg');
}

/** The line added to the message: where it is, then what it says. */
function context(el, selected) {
  const { where } = describe(el);
  const inNode = !!el.closest('svg') && [...ancestors(el)].some((a) => a.localName !== 'svg' && a.querySelector(':scope > title'));
  const text = clip(squash(selected ?? (inNode ? '' : textOf(el))));
  const label = where || 'Page';
  return text ? `[${label}] “${text}”` : `[${label}]`;
}
