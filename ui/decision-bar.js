// reasonBoard decision bar: the same at the bottom of every page of a decision (the decision page and each
// deep dive), and the only place where the developer finishes: they choose an option and send it to the
// agent, or stop the task, from whichever page they are on.
// The choice, the optional reason for it, and whether to record the decision are shared by the decision's tabs (localStorage, per
// decision), so what is picked or written on one page shows on the others.
// SECURITY: option names were written by an LLM: text nodes only (h()), never HTML.
import { h, s, api, decisionId, withHelp } from './shared.js';
import { tr, rich, serverText } from './i18n.js';

const STORE_KEY = `reasonboard:choice:${decisionId}`;

// Whatever happened, the last line says the same: this tab is done, the agent is in the terminal.
const NEXT = tr('bar.next');

// The agent wasn't waiting for this click (after Esc, say): it learns of it when the developer
// next writes in its chat.
const PAUSED = () => rich('bar.paused', { continue: h('kbd', {}, tr('continue')) });

/**
 * Mount the bar (hidden until the options arrive).
 * @param {object} o
 * @param {(id: string | null, how: { remote: boolean }) => void} [o.onSelect] - the choice changed here, or in another tab (remote)
 * @param {() => void} o.onSent - the decision was sent from this page: the page closes itself; the bar shows what happened
 * @param {() => void} o.onStopped - the task was stopped from this page: the same
 * @param {(status: string) => void} o.onClosed - the decision turned out to be closed already, or reasonBoard stopped
 */
export function createDecisionBar({ onSelect = () => {}, onSent, onStopped, onClosed }) {
  let options = [];
  let optionsKey = '';
  let selected = null;
  let closed = false;
  let busy = false; // sending the decision, or stopping the task

  const choice = h('select', { id: 'choice', class: 'choice-select', 'aria-labelledby': 'choice-label', 'aria-describedby': 'bar-help' });
  // Off: the agent writes no decision record, so there is no use for the reason and its box folds away (CSS, from :checked).
  const record = h('input', { type: 'checkbox', role: 'switch', id: 'record', class: 'record-switch', checked: true });
  const why = h('textarea', { id: 'why', class: 'why-input', rows: 2, maxlength: 2000, placeholder: tr('bar.why.placeholder') });
  const confirm = h('button', { type: 'submit', id: 'confirm', disabled: true }, tr('bar.confirm'));
  const stopLabel = h('span', {}, tr('bar.stop'));
  const stopBtn = h(
    'button',
    { type: 'button', id: 'stop-btn', title: tr('bar.stop.tip'), onclick: () => stop() },
    s('svg', { viewBox: '0 0 24 24', width: '14', height: '14', 'aria-hidden': 'true', class: 'stop-icon' }, s('rect', { x: '4', y: '4', width: '16', height: '16', rx: '3' })),
    stopLabel
  );
  const help = h(
    'p',
    { id: 'bar-help', class: 'bar-help' },
    rich('bar.help', {
      step: h('strong', { class: 'bar-help-step' }, tr('bar.step')),
      confirm: h('strong', {}, tr('bar.confirm')),
      stop: h('strong', {}, tr('bar.stop')),
    })
  );
  const error = h('p', { id: 'bar-error', class: 'bar-error', role: 'alert', hidden: true });
  const inner = h(
    'div',
    { class: 'bar-inner' },
    help,
    h('label', { class: 'bar-record', title: tr('bar.record.tip') }, h('span', { class: 'bar-label' }, tr('bar.record')), record),
    h('div', { class: 'bar-why' }, h('div', { class: 'bar-why-in' }, h('label', { class: 'bar-label', for: 'why' }, tr('bar.why')), why)),
    h('div', { class: 'bar-choice' }, h('span', { class: 'bar-label', id: 'choice-label' }, tr('bar.choice')), withHelp(choice, 'choice', 'choice-dock')),
    h('div', { class: 'bar-actions' }, withHelp(stopBtn, 'stop', 'btn btn-stop'), withHelp(confirm, 'confirm', 'btn btn-primary')),
    error
  );
  // After the decision is sent or the task stopped: what happened, where the developer clicked.
  const done = h('div', { id: 'bar-done', class: 'bar-done', role: 'status', tabindex: -1, hidden: true });
  const el = h('form', { id: 'bar', class: 'bar', 'aria-label': tr('bar.label'), hidden: true }, inner, done);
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
      localStorage.setItem(STORE_KEY, JSON.stringify({ optionId: selected, why: why.value, record: record.checked }));
    } catch {
      /* private mode or full: the choice just stays on this page */
    }
  };
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY || e.newValue == null || closed) return;
    const s = load();
    why.value = s.why ?? '';
    record.checked = s.record !== false;
    if ((s.optionId ?? null) === selected) return;
    set(s.optionId ?? null);
    onSelect(selected, { remote: true });
  });

  function set(id) {
    selected = id && options.some((o) => o.id === id) ? id : null;
    choice.value = selected ?? '';
    if (!busy) confirm.disabled = !selected || closed;
  }

  choice.addEventListener('change', () => {
    set(choice.value || null);
    save();
    onSelect(selected, { remote: false });
  });
  why.addEventListener('input', save);
  record.addEventListener('change', save);
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    if (selected) send();
  });

  // ---------- finishing: send the decision, or stop the task ----------
  async function send() {
    if (closed || busy) return;
    disarm();
    setBusy(true);
    confirm.textContent = tr('bar.sending');
    const r = await post('/submit', record.checked ? { optionId: selected, rationale: why.value } : { optionId: selected, record: false }, 'bar.error.send');
    confirm.textContent = tr('bar.confirm');
    if (!r) return;
    const name = options.find((o) => o.id === selected)?.name ?? selected;
    finish(onSent, tr(r.listening ? 'bar.sent' : 'bar.saved', { option: name }), r.listening ? tr(record.checked ? 'bar.sent.detail' : 'bar.sent.detail.norecord') : PAUSED());
  }

  // Two clicks (no browser dialog): the first arms the button for a few seconds, the second stops.
  let armTimer;
  function disarm() {
    clearTimeout(armTimer);
    stopBtn.classList.remove('armed');
    stopLabel.textContent = tr('bar.stop');
  }
  async function stop() {
    if (closed || busy) return;
    if (!stopBtn.classList.contains('armed')) {
      stopBtn.classList.add('armed');
      stopLabel.textContent = tr('bar.stop.again');
      armTimer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    setBusy(true);
    stopLabel.textContent = tr('bar.stopping');
    const r = await post('/stop', {}, 'bar.error.stop');
    stopLabel.textContent = tr('bar.stop');
    if (r) finish(onStopped, tr('bar.stopped'), tr(r.listening ? 'bar.stopped.detail' : 'bar.stopped.busy'));
  }

  // Resolves to nothing when it didn't work: the bar says so, or the page closes (it was closed already).
  async function post(path, body, failed) {
    error.hidden = true;
    try {
      const r = await api(path, { method: 'POST', body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return { listening: j.agentListening !== false };
      if (r.status === 409) return void onClosed(j.status);
      if (r.status === 404) return void onClosed('expired');
      throw new Error(j.error ?? `HTTP ${r.status}`);
    } catch (e) {
      if (e instanceof TypeError) return void onClosed('gone'); // fetch found no server: reasonBoard has stopped
      setBusy(false);
      error.textContent = tr(failed, { error: serverText(e.message ?? e) });
      error.hidden = false;
    }
  }

  function setBusy(on) {
    busy = on;
    confirm.disabled = on || !selected;
    choice.disabled = why.disabled = record.disabled = stopBtn.disabled = on;
  }

  function finish(closePage, title, detail) {
    closed = true;
    forget();
    closePage();
    receipt(title, detail);
  }

  // The answer appears where the developer clicked, in place of the controls, rather than in a banner
  // at the top they would have to scroll to. Its last line always says what to do now.
  function receipt(title, detail) {
    inner.hidden = true;
    done.replaceChildren(
      h('span', { class: 'bar-done-icon', 'aria-hidden': 'true' }, '✓'),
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
      choice.replaceChildren(h('option', { value: '' }, tr('bar.select')), ...opts.map((o, i) => h('option', { value: o.id }, `${i + 1}. ${o.name}`)));
      if (first) {
        const s = load();
        why.value = s.why ?? '';
        record.checked = s.record !== false;
        set(s.optionId ?? null);
      } else set(selected);
      if (!closed) el.hidden = false;
    },
    /** The decision closed some other way: the bar goes away (the page says what happened). */
    close() {
      closed = true;
      forget();
      if (done.hidden) el.hidden = true;
    },
  };
}
