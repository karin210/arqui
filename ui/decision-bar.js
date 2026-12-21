// arqui decision bar: the same at the bottom of every page of a decision (the decision page and each
// deep dive). The developer picks an option, adds an optional rationale, and confirms or skips from
// whichever page they are on. The choice and the rationale are shared by the decision's tabs
// (localStorage, per decision), so picking on one page shows on the others.
// SECURITY: option names were written by an LLM: text nodes only (h()), never HTML.
import { h, api, decisionId } from './shared.js';

const STORE_KEY = `arqui:choice:${decisionId}`;

// Whatever happened, the last line says the same: this tab is done, the agent is in the terminal.
const NEXT = 'You can close this tab and continue with the agent in your terminal.';

/**
 * Mount the bar (hidden until the options arrive).
 * @param {object} o
 * @param {(id: string | null, how: { remote: boolean }) => void} [o.onSelect] - the choice changed here, or in another tab (remote)
 * @param {(kind: 'decided' | 'dismissed') => void} o.onSent - the decision was sent from this page: the page closes itself; the bar shows what happened
 * @param {(status: string) => void} o.onClosed - the decision turned out to be closed already, or arqui stopped
 */
export function createDecisionBar({ onSelect = () => {}, onSent, onClosed }) {
  let options = [];
  let optionsKey = '';
  let selected = null;
  let closed = false;
  let sending = false;

  const choice = h('select', { id: 'choice', class: 'choice-select', 'aria-labelledby': 'choice-label' });
  const why = h('textarea', { id: 'why', rows: 2, maxlength: 2000, placeholder: 'Why this option? (optional)' });
  const later = h('button', { type: 'button', id: 'later', class: 'btn btn-ghost' }, 'Not now');
  const confirm = h('button', { type: 'submit', id: 'confirm', class: 'btn btn-primary', disabled: true }, 'Confirm decision');
  const error = h('p', { id: 'bar-error', class: 'bar-error', role: 'alert', hidden: true });
  const inner = h(
    'div',
    { class: 'bar-inner' },
    h('div', { class: 'bar-choice' }, h('span', { class: 'bar-label', id: 'choice-label' }, 'Your choice'), choice),
    h('label', { class: 'bar-why' }, h('span', { class: 'visually-hidden' }, 'Why this option?'), why),
    h('div', { class: 'bar-actions' }, later, confirm),
    error
  );
  // After the decision is sent: what happened, where the developer clicked.
  const done = h('div', { id: 'bar-done', class: 'bar-done', role: 'status', tabindex: -1, hidden: true });
  const el = h('form', { id: 'bar', class: 'bar', 'aria-label': 'Your decision', hidden: true }, inner, done);
  document.body.append(el);

  // ---------- the choice, shared by the decision's tabs ----------
  const load = () => {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    } catch {
      return {};
    }
  };
  const save = () => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ optionId: selected, why: why.value }));
    } catch {
      /* private mode or full: the choice just stays on this page */
    }
  };
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY || e.newValue == null || closed) return;
    const s = load();
    if (document.activeElement !== why) why.value = s.why ?? '';
    if ((s.optionId ?? null) === selected) return;
    set(s.optionId ?? null);
    onSelect(selected, { remote: true });
  });

  function set(id) {
    selected = id && options.some((o) => o.id === id) ? id : null;
    choice.value = selected ?? '';
    if (!sending) confirm.disabled = !selected || closed;
  }

  choice.addEventListener('change', () => {
    set(choice.value || null);
    save();
    onSelect(selected, { remote: false });
  });
  why.addEventListener('input', save);
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    if (selected) send('submit');
  });
  later.addEventListener('click', () => send('cancel'));

  // ---------- sending ----------
  async function send(kind) {
    if (closed || sending) return;
    setBusy(true);
    error.hidden = true;
    const body = kind === 'submit' ? { optionId: selected, rationale: why.value } : {};
    try {
      const r = await api(`/${kind}`, { method: 'POST', body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return finish(kind, j.agentListening !== false);
      if (r.status === 409) return onClosed(j.status);
      if (r.status === 404) return onClosed('expired');
      throw new Error(j.error ?? `HTTP ${r.status}`);
    } catch (e) {
      if (e instanceof TypeError) return onClosed('gone'); // fetch found no server: arqui has stopped
      setBusy(false);
      error.textContent = `Could not send: ${e.message ?? e}. Try again.`;
      error.hidden = false;
    }
  }

  function setBusy(busy) {
    sending = busy;
    confirm.disabled = busy || !selected;
    later.disabled = busy;
    choice.disabled = busy;
    confirm.textContent = busy ? 'Sending…' : 'Confirm decision';
  }

  function finish(kind, listening) {
    const name = options.find((o) => o.id === selected)?.name ?? selected;
    closed = true;
    forget();
    onSent(kind === 'submit' ? 'decided' : 'dismissed');
    // The agent wasn't waiting for this click (after Esc, say): it learns of it when the developer
    // next writes in its chat.
    const paused = ['The agent isn’t listening right now. In its terminal, approve its request if it’s asking for permission; if not, say ', h('kbd', {}, 'continue'), ' to it.'];
    if (kind === 'submit') receipt('ok', listening ? `Decision sent: ${name}` : `Decision saved: ${name}`, listening ? 'The agent has it and is carrying on.' : paused);
    else receipt('warn', 'No option chosen.', listening ? 'The agent knows, and will ask you how to go on.' : paused);
  }

  // The answer appears where the developer clicked, in place of the controls, rather than in a banner
  // at the top they would have to scroll to. Its last line always says what to do now.
  function receipt(kind, title, detail) {
    inner.hidden = true;
    done.className = `bar-done ${kind}`;
    done.replaceChildren(
      h('span', { class: 'bar-done-icon', 'aria-hidden': 'true' }, kind === 'ok' ? '✓' : '–'),
      h(
        'div',
        { class: 'bar-done-text' },
        h('p', { class: 'bar-done-title' }, title),
        h('p', { class: 'bar-done-detail' }, detail),
        h('p', { class: 'bar-done-next' }, NEXT)
      )
    );
    done.hidden = false;
    el.hidden = false;
    done.focus({ preventScroll: true });
  }

  function forget() {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      /* nothing stored */
    }
  }

  return {
    el,
    get selected() {
      return selected;
    },
    /** The decision's options (again after a revision). The first call restores this decision's saved choice. */
    setOptions(opts) {
      const key = JSON.stringify(opts.map((o) => [o.id, o.name]));
      if (key === optionsKey) return;
      const first = !optionsKey;
      optionsKey = key;
      options = opts;
      choice.replaceChildren(h('option', { value: '' }, 'Select an option'), ...opts.map((o, i) => h('option', { value: o.id }, `${i + 1}. ${o.name}`)));
      if (first) {
        const s = load();
        why.value = s.why ?? '';
        set(s.optionId ?? null);
      } else set(selected);
      if (!closed) el.hidden = false;
    },
    /** Choose an option from the page (a card, "Choose this option"). Other tabs follow. */
    select(id) {
      if (closed) return;
      set(id);
      save();
    },
    /** The decision closed some other way: the bar goes away (the page says what happened). */
    close() {
      closed = true;
      forget();
      if (done.hidden) el.hidden = true;
    },
  };
}
