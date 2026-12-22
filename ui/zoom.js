// reasonBoard diagram zoom: the same for every SVG diagram (the architecture diagram, graphs and sequences).
// A diagram shrinks to its figure's width only while its smallest text stays readable (MIN_TEXT); past
// that, the figure scrolls. From there it can be zoomed in, or out until all of its width fits.
// The figure scrolls and pans: drag, scrollbars or arrow keys.
import { h } from './shared.js';
import { tr } from './i18n.js';

const MIN_TEXT = 11; // px on screen: a diagram's smallest text, unless the developer zooms out
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
const EPS = 1e-3;

const svgOf = (fig) => fig.querySelector('svg.diagram');
const natural = (svg) => svg.getAttribute('viewBox').split(' ').slice(2).map(Number); // [width, height]

// Scales of the diagram's natural size. `fit`: its whole width shows. `readable`: its smallest text is MIN_TEXT.
function measure(fig, svg) {
  const cs = getComputedStyle(fig);
  const inner = fig.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 1; // 1: clientWidth is rounded
  const smallest = Math.min(...[...svg.querySelectorAll('text')].map((t) => parseFloat(getComputedStyle(t).fontSize)));
  const fit = Math.min(1, inner / natural(svg)[0]);
  const readable = Math.min(1, MIN_TEXT / smallest);
  return { inner, fit, readable, normal: Math.max(fit, readable) };
}

// Next to other blocks, a diagram too wide for its column at a readable size takes the whole row.
function widen(fig, svg) {
  const block = fig.closest('.dgrid > .dblock');
  if (!block) return;
  const { inner, readable } = measure(fig, svg);
  const column = parseFloat(getComputedStyle(block.parentElement).gridTemplateColumns); // the first one: they are all equal
  block.classList.toggle('wide', natural(svg)[0] * readable + block.clientWidth - inner > column);
}

/**
 * Zoom and pan for the diagram in `fig` (its `svg.diagram`; after replacing it, call `apply`).
 * `view` keeps the zoom (null: the default size, else a scale of the natural size) and the scroll position:
 * pass the same one again when the figure is drawn again. Returns the buttons, for the caller to place.
 */
export function zoomable(fig, view = { zoom: null, left: null, top: 0 }) {
  const button = (cls, text, label, tip, onclick) => h('button', { type: 'button', class: cls, 'aria-label': label, title: tip, onclick }, text);
  const out = button('zoom-btn', '−', tr('diagram.zoom.out'), tr('diagram.zoom.out.tip'), () => zoomBy(1 / ZOOM_STEP));
  const reset = button('zoom-level', '100%', tr('diagram.zoom.reset'), tr('diagram.zoom.reset.tip'), () => zoomTo(null));
  const into = button('zoom-btn', '+', tr('diagram.zoom.in'), tr('diagram.zoom.in.tip'), () => zoomBy(ZOOM_STEP));
  const controls = h('div', { class: 'zoom-ctl', role: 'group', 'aria-label': tr('diagram.zoom.group'), title: tr('diagram.zoom.hint'), 'data-noexport': '' }, out, reset, into);
  fig.tabIndex = 0; // for the keys below, and the arrow keys

  let placed = false; // the remembered scroll position is back
  function apply() {
    const svg = svgOf(fig);
    if (!svg || !fig.clientWidth) return; // not on the page yet, or hidden
    widen(fig, svg);
    const { inner, fit, normal } = measure(fig, svg);
    const scale = view.zoom == null ? normal : Math.min(ZOOM_MAX, Math.max(fit, view.zoom));
    const [w, height] = natural(svg);
    svg.setAttribute('width', w * scale);
    svg.setAttribute('height', height * scale);
    const zoomed = scale > normal + EPS;
    fig.classList.toggle('is-zoomed', zoomed);
    fig.classList.toggle('can-pan', zoomed || w * scale > inner + 1);
    reset.textContent = `${Math.round(scale * 100)}%`;
    reset.disabled = view.zoom == null;
    out.disabled = scale <= fit + EPS;
    into.disabled = scale >= ZOOM_MAX - EPS;
    if (!placed) {
      placed = true;
      const over = fig.scrollWidth - fig.clientWidth;
      // a little too wide: start centred, so that only its blank margins are cut; much too wide: from its start
      fig.scrollLeft = view.left ?? (over < inner * 0.1 ? over / 2 : 0);
      fig.scrollTop = view.top;
    }
  }

  // Zoom to `next` (null: the default size), keeping the diagram point under `anchor` (client
  // coordinates; default: the middle of the visible part of the figure) in place.
  function zoomTo(next, anchor) {
    const svg = svgOf(fig);
    if (!svg) return;
    if (!anchor) {
      const r = fig.getBoundingClientRect();
      anchor = { x: (r.left + r.right) / 2, y: (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2 };
    }
    const before = svg.getBoundingClientRect();
    const old = before.width / natural(svg)[0];
    const px = (anchor.x - before.left) / old;
    const py = (anchor.y - before.top) / old;
    const { fit, normal } = measure(fig, svg);
    const scale = next == null ? normal : Math.min(ZOOM_MAX, Math.max(fit, next));
    view.zoom = Math.abs(scale - normal) <= EPS ? null : scale;
    apply();
    const after = svg.getBoundingClientRect();
    const now = after.width / natural(svg)[0];
    fig.scrollLeft += after.left + px * now - anchor.x;
    fig.scrollTop += after.top + py * now - anchor.y;
  }

  function zoomBy(factor, anchor) {
    const svg = svgOf(fig);
    if (svg) zoomTo((svg.getBoundingClientRect().width / natural(svg)[0]) * factor, anchor);
  }

  // Ctrl/Cmd + wheel, and trackpad pinch (which browsers send as ctrl + wheel), zoom at the pointer.
  fig.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || !svgOf(fig)) return;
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
    else if (e.key === '0') zoomTo(null);
    else return;
    e.preventDefault();
  });

  // Drag to pan when there is more to see (mouse and pen; touch already scrolls natively).
  let drag = null;
  fig.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch' || !fig.classList.contains('can-pan')) return;
    if (!e.target.closest('svg.diagram')) return; // the caption's text and links, and the scrollbars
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

  fig.addEventListener('scroll', () => {
    if (!fig.isConnected) return;
    view.left = fig.scrollLeft;
    view.top = fig.scrollTop;
  }, { passive: true });

  // The default size follows the figure's width. The first call comes when the figure is on the page.
  new ResizeObserver(apply).observe(fig);
  return { controls, apply };
}
