// reasonBoard context picker: the discussion panel's "point at something" button. It works like the
// browser inspector's element picker: hover highlights the element under the pointer (margin,
// border, padding and content boxes) and the keys walk the tree as in the Elements panel (← parent,
// → first child, ↑ ↓ previous / next node). A click or Enter adds it; dragging over text adds the
// selected text instead; Esc cancels. The excluded parts (the discussion panel, the decision bar)
// are left alone: no highlight there, and they work as usual. What is added is a line the
// agent can place: where on the page (section, block, tab, table row and column, diagram node) and
// what it says.
// SECURITY: the page text is LLM-written: it is only read (textContent) and shown with text nodes.
import { h } from './shared.js';
import { tr } from './i18n.js';

const MAX_QUOTE = 300;
let active = null; // the running picker, if any

export const isPicking = () => !!active;
export const stopPicking = () => active?.stop(null);

/**
 * Start picking. `onDone(text, el)` gets the context line and the element, or null when cancelled.
 * @param {{ exclude: Element[], onDone: (text: string | null) => void }} o - `exclude`: parts of the
 *   page that are not picked from; styles.css keeps their usual cursors
 */
export function startPicking({ exclude, onDone }) {
  if (active) active.stop(null);
  const ui = buildUi();
  const outside = (n) => n instanceof Node && exclude.some((x) => x.contains(n));
  const own = (n) => n instanceof Node && (ui.root.contains(n) || outside(n));
  let cur = null;
  let trail = null; // the deepest element of the current path: → walks back down it after ←
  let pointer = null; // last pointer position, to re-pick under it after a scroll
  let dragging = false;

  const pickable = (n) =>
    n instanceof Element && n !== document.documentElement && document.body.contains(n) && !own(n) && !/^(script|style|title|defs|desc)$/i.test(n.localName) && n.getClientRects().length > 0;

  function set(el) {
    if (el === cur) return void draw();
    cur = el;
    if (el && (!trail || !el.contains(trail))) trail = el;
    draw();
  }

  function draw() {
    ui.box.hidden = !cur || dragging;
    if (!cur || dragging) return;
    boxes(cur, ui);
  }

  // ---------- keys: the Elements panel's tree navigation ----------
  // → goes back down the path you came up first, as the Elements panel re-expands it.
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
      set(next);
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  // ---------- pointer: hover picks, click adds; the page's own handlers never see these ----------
  // Over an excluded part, nothing is highlighted: it looks and works as usual.
  const under = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el && !own(el) ? el : null;
  };
  function onMove(e) {
    pointer = { x: e.clientX, y: e.clientY };
    if (outside(e.target)) return set(null);
    dragging = (e.buttons & 1) === 1;
    set(under(e.clientX, e.clientY) ?? cur);
  }
  function onDown(e) {
    // A click in the panel or the bar (to type, to decide): picking ends and the click goes on as usual.
    // The picker's own button toggles it itself.
    if (outside(e.target)) return void (e.target.closest?.('[data-pick-toggle]') || stop(null));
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
    finish(under(e.clientX, e.clientY) ?? cur);
  }
  const block = (e) => !own(e.target) && (e.preventDefault(), e.stopPropagation());
  const redraw = () => draw();
  // The page moved under a still pointer: what is under it now, as the inspector does.
  const onScroll = () => {
    if (!pointer || dragging) return draw();
    const at = document.elementFromPoint(pointer.x, pointer.y);
    set(outside(at) ? null : under(pointer.x, pointer.y) ?? cur);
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

  function finish(el, selected) {
    if (!el) return;
    stop(context(el, selected), el);
  }

  function stop(result, el = null) {
    if (active !== api) return;
    active = null;
    for (const [t, f] of listeners) window.removeEventListener(t, f, { capture: true });
    document.documentElement.classList.remove('picking');
    ui.root.remove();
    onDone(result, el);
  }

  const api = { stop };
  active = api;
  document.body.append(ui.root);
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
  return { root: h('div', { class: 'picker' }, box), box, margin, border, padding, content };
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

// ---------- finding a picked element again: hovering its reference highlights it ----------
// The page is rebuilt from each snapshot, so the element itself doesn't last: a path does. Child
// positions from the closest ancestor with an id, plus the start of its text to check it is still the
// same thing there. Kept in the browser only; never sent.

/** @returns {{ page: string, root: string, path: number[], text: string }} */
export function locate(el) {
  const path = [];
  let n = el;
  for (; n && n !== document.body && !n.id; n = n.parentElement) path.unshift([...n.parentElement.children].indexOf(n));
  return { page: location.pathname, root: n && n !== document.body ? n.id : '', path, text: clip(textOf(el), 80) };
}

/** The element a `locate()` result points at, if it is on this page and still shows the same text. */
export function relocate(loc) {
  if (!loc || loc.page !== location.pathname) return null;
  let n = loc.root ? document.getElementById(loc.root) : document.body;
  for (const i of loc.path ?? []) n = n?.children[i];
  return n && n.getClientRects().length > 0 && clip(textOf(n), 80) === loc.text ? n : null;
}

let lit = null; // { loc, ui, timer } while a reference is hovered
// Found again at each draw: a snapshot may rebuild the page, a deep dive's parts move it as they arrive.
function redrawLit() {
  const el = lit && relocate(lit.loc);
  if (!lit) return;
  lit.ui.box.hidden = !el;
  if (el) boxes(el, lit.ui);
}

/**
 * Highlight what a `locate()` result points at, as the picker did, scrolling it into view if it is
 * off screen. Returns false when it isn't on this page (any more).
 */
export function highlight(loc) {
  unhighlight();
  const el = relocate(loc);
  if (!el || active) return !!el;
  const ui = buildUi();
  document.body.append(ui.root);
  lit = { loc, ui, timer: setInterval(redrawLit, 500) };
  const r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) el.scrollIntoView({ block: 'center', inline: 'nearest' }); // not under the sticky top bar
  redrawLit();
  window.addEventListener('scroll', redrawLit, { capture: true, passive: true });
  window.addEventListener('resize', redrawLit);
  return true;
}

export function unhighlight() {
  if (!lit) return;
  clearInterval(lit.timer);
  lit.ui.root.remove();
  lit = null;
  window.removeEventListener('scroll', redrawLit, { capture: true });
  window.removeEventListener('resize', redrawLit);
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
  if (document.body.classList.contains('dive-page')) add(tr('pick.dive', { quote: q(textOf(document.getElementById('title'))) }));

  const card = el.closest('.card');
  const section = el.closest('section.block, .benefits-block');
  if (card) add(tr('pick.option', { quote: q(textOf(card.querySelector('.card-top h3'))) }));
  else if (el.closest('#rec')) add(tr('rec.label'));
  else if (el.closest('.intro')) add(el.closest('#context, #context-h, #ctx-toggle') ? tr('intro.context') : tr('pick.intro'));
  else if (el.closest('.topbar')) add(tr('pick.topbar'));
  else if (el.closest('.toc')) add(tr('pick.toc'));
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
  if (tab && !el.closest('[role="tablist"]')) add(tr('pick.tab', { quote: q(textOf(tab)) }));

  // A table: the row and the column, as their headers name them.
  const cell = el.closest('td, th');
  const row = el.closest('tr');
  if (row) {
    const label = row.querySelector('th[scope="row"]') ?? row.cells[0];
    if (label && label !== cell) add(tr('pick.row', { quote: q(textOf(label)) }));
    if (cell) {
      const head = cell.closest('table')?.tHead?.rows;
      const col = head?.[head.length - 1]?.cells[cell.cellIndex];
      if (col && col !== cell && !cell.closest('thead') && textOf(col)) add(tr('pick.column', { quote: q(textOf(col)) }));
    }
  }

  // A diagram: the node (its tooltip names it fully), else the diagram itself.
  const titled = el.closest('svg') ? [...ancestors(el)].find((a) => a.querySelector(':scope > title')) : null;
  if (titled && titled.localName !== 'svg') add(tr('pick.node', { quote: q(squash(titled.querySelector(':scope > title').textContent)) }));
  else if (el.closest('svg.diagram')) add(el.closest('svg.diagram').getAttribute('aria-label') || tr('diagram.generic'));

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
  const label = where || tr('pick.page');
  return text ? `[${label}] “${text}”` : `[${label}]`;
}
