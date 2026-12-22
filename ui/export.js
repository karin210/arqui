// reasonBoard image export: every section of the decision page and of the deep dives (tables, charts,
// diagrams...) gets "Copy as image" and "Download PNG" buttons. No library: the section is cloned,
// laid out off screen with the page's own stylesheet to measure it, then drawn from an SVG
// <foreignObject> (the clone + the stylesheet) onto a canvas.
// SECURITY: the clone carries LLM-written text, but it is only ever rendered as an image (no
// scripts run in an SVG image). Styles go through the CSSOM, never style attributes (the CSP).
import { h, s } from './shared.js';
import { tr } from './i18n.js';

const MAX_SIDE = 16000; // canvas pixels: browsers refuse bigger canvases
const MAX_WIDTH = 4000; // CSS pixels: how far a wide table or diagram may widen the image
const PAD = 20;

/** Give the sections under `root` their export buttons. Idempotent: call it after every render. */
export function enableExport(root = document) {
  for (const sec of root.querySelectorAll('section.block')) {
    const head = sec.querySelector(':scope > .block-head');
    if (!head || sec.querySelector('.options') || head.querySelector(':scope > .xport')) continue;
    head.querySelector(':scope > h2')?.after(buttons(sec, () => sec.querySelector(':scope > .block-head h2')?.textContent));
  }
  // A section with several blocks: each block can be exported on its own too.
  for (const blk of root.querySelectorAll('.dgrid:not(.n1) > .dblock')) {
    if (blk.querySelector(':scope > .xport')) continue;
    const name = () => blk.querySelector(':scope > .dblock-h')?.textContent || blk.closest('section')?.querySelector('h2')?.textContent;
    blk.append(buttons(blk, name, 'xport-float'));
  }
}

const ICON = {
  copy: ['M9 9h10v10H9z', 'M5 15V5h10'],
  download: ['M12 4v11', 'm7 10 5 5 5-5', 'M5 20h14'],
  done: ['m5 12 5 5 9-10'],
};
const icon = (paths) =>
  s('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, paths.map((d) => s('path', { d })));

function buttons(target, name, extra = '') {
  const btn = (kind, text, run) => {
    const b = h('button', { type: 'button', class: 'xport-btn', title: text, 'aria-label': text, onclick: () => act(b, kind, run) }, icon(ICON[kind]));
    return b;
  };
  return h(
    'span',
    { class: `xport ${extra}`.trim(), role: 'group', 'aria-label': tr('export.label'), 'data-noexport': '' },
    btn('copy', tr('export.copy'), () => copyImage(target)),
    btn('download', tr('export.download'), () => downloadImage(target, name()))
  );
}

async function act(b, kind, run) {
  if (b.disabled) return;
  b.disabled = true;
  try {
    await run();
    flash(b, kind, 'done', tr(kind === 'copy' ? 'export.copied' : 'export.downloaded'));
  } catch (err) {
    console.error('reasonboard: image export failed', err);
    flash(b, kind, 'fail', tr(kind === 'copy' ? 'export.copy.failed' : 'export.download.failed'));
  } finally {
    b.disabled = false;
  }
}

function flash(b, kind, cls, text) {
  const title = b.title;
  b.classList.add(cls);
  b.title = text;
  if (cls === 'done') b.replaceChildren(icon(ICON.done));
  setTimeout(() => {
    b.classList.remove(cls);
    b.title = title;
    b.replaceChildren(icon(ICON[kind]));
  }, 1600);
}

// ---------- the actions ----------
async function copyImage(el) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('clipboard images not supported');
  // The promise goes straight into the ClipboardItem: Safari needs write() called inside the click.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': render(el).then((r) => r.png ?? Promise.reject(new Error('canvas tainted'))) })]);
}

async function downloadImage(el, name) {
  const r = await render(el);
  // A browser that taints canvases drawn from a <foreignObject> (old Safari) still gets the SVG.
  const blob = r.png ?? new Blob([r.svg], { type: 'image/svg+xml' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `${slug(name)}.${r.png ? 'png' : 'svg'}` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const slug = (t) => (t ?? '').toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}_]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'reasonboard';

// ---------- rendering ----------
/** el -> { png: Blob | null, svg: string }. */
async function render(el) {
  const { frame, width, height } = layout(el);
  const css = h('style', {}, await withFonts(pageCss()));
  frame.prepend(css); // only now, detached: a <style> in the live page would break the CSP
  const xml = new XMLSerializer().serializeToString(frame);
  const scale = Math.min(Math.max(2, devicePixelRatio || 1), MAX_SIDE / width, MAX_SIDE / height);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width * scale)}" height="${Math.ceil(height * scale)}" viewBox="0 0 ${width} ${height}">` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">${xml}</foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  let png = null;
  try {
    png = await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('empty canvas'))), 'image/png'));
  } catch (err) {
    if (err?.name !== 'SecurityError') throw err;
  }
  return { png, svg };
}

// The clone, inside copies of its ancestors (so selectors such as `.dive-page .x` or `.tab-body > .x`
// still match), inside a frame that carries the page's colours and font. It is laid out off screen
// to measure it, widened until nothing scrolls sideways, then detached.
function layout(el) {
  const clone = el.cloneNode(true);
  for (const n of clone.querySelectorAll('[data-noexport]')) n.remove();
  clone.classList.add('xp-root');
  clone.style.margin = '0';
  // Diagrams at their natural size, not zoomed in or shrunk to the page.
  for (const svg of clone.querySelectorAll('svg.diagram[viewBox]')) {
    const [, , w, ht] = svg.getAttribute('viewBox').split(/[\s,]+/).map(Number);
    svg.setAttribute('width', w);
    svg.setAttribute('height', ht);
  }
  for (const n of clone.querySelectorAll('.is-zoomed')) n.classList.remove('is-zoomed'); // no height cap

  let inner = clone;
  for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
    const copy = document.createElement(a === document.body ? 'div' : a.localName);
    copy.className = a.className;
    copy.classList.add('xp-anc');
    copy.append(inner);
    inner = copy;
  }

  const frame = h('div', { class: 'xp-frame' }, inner);
  const root = getComputedStyle(document.documentElement);
  for (const v of cssVars()) frame.style.setProperty(v, root.getPropertyValue(v));
  const body = getComputedStyle(document.body);
  for (const p of ['font', 'color', 'background-color', 'letter-spacing']) frame.style.setProperty(p, body.getPropertyValue(p));
  frame.style.padding = `${PAD}px`;
  frame.style.boxSizing = 'border-box';
  // Off screen, for measuring only.
  frame.style.position = 'fixed';
  frame.style.left = '-100000px';
  frame.style.top = '0';
  document.body.append(frame);

  // Anything that scrolls shows all of its content: no height cap, and the image widens
  // (a table or a diagram wider than the page) until nothing needs a horizontal scrollbar.
  const scrollers = [clone, ...clone.querySelectorAll('*')].filter((n) => /auto|scroll/.test(getComputedStyle(n).overflow));
  for (const n of scrollers) n.style.maxHeight = 'none';
  // A scroller in one column of a grid only gets its share of the extra width, so each step is
  // scaled by how much the last one actually gave it.
  const deficitAt = (w) => {
    frame.style.width = `${w}px`;
    return Math.max(0, ...scrollers.map((n) => n.scrollWidth - n.clientWidth));
  };
  let width = Math.ceil(el.getBoundingClientRect().width) + 2 * PAD;
  let deficit = deficitAt(width);
  let share = 1;
  for (let i = 0; i < 8 && deficit > 1 && width < MAX_WIDTH; i++) {
    const step = Math.ceil(deficit / share) + 1;
    width = Math.min(MAX_WIDTH, width + step);
    const next = deficitAt(width);
    share = Math.min(1, Math.max(0.1, (deficit - next) / step));
    deficit = next;
  }
  // What still overflows by a pixel or two is clipped rather than drawn with a scrollbar.
  if (deficit <= 2) for (const n of scrollers) n.style.overflow = 'hidden';
  const height = Math.ceil(frame.getBoundingClientRect().height);
  frame.remove();
  for (const p of ['position', 'left', 'top']) frame.style.removeProperty(p);
  frame.style.height = `${height}px`;
  return { frame, width, height };
}

let cssCache = null;
function pageCss() {
  cssCache ??= [...document.styleSheets]
    .flatMap((ss) => {
      try {
        return [...ss.cssRules].map((r) => r.cssText);
      } catch {
        return []; // a stylesheet from elsewhere: not readable, and not ours
      }
    })
    .join('\n');
  return cssCache;
}

// An SVG image can't load anything, so the page's fonts go into it as data: URLs.
let fontsCache = null;
async function withFonts(css) {
  fontsCache ??= (async () => {
    const urls = [...new Set([...css.matchAll(/url\("([^"]+\.woff2)"\)/g)].map((m) => m[1]))];
    return Promise.all(urls.map(async (url) => [url, await dataUrl(url)]));
  })();
  for (const [url, data] of await fontsCache) if (data) css = css.replaceAll(url, data);
  return css;
}

async function dataUrl(url) {
  try {
    const blob = await (await fetch(url)).blob();
    return await new Promise((ok, no) => Object.assign(new FileReader(), { onload: (e) => ok(e.target.result), onerror: no }).readAsDataURL(blob));
  } catch {
    return null; // the image falls back to the system's font
  }
}

let varsCache = null;
const cssVars = () => (varsCache ??= [...new Set(pageCss().match(/--[\w-]+(?=\s*:)/g) ?? [])]);
