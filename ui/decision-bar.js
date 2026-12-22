// reasonBoard decision bar: the same at the bottom of every page of a decision (the decision page and each
// deep dive), and the only place where the developer finishes: they choose an option and send it to the
// agent, or stop the task, from whichever page they are on.
// The choice is shared by the decision's tabs (localStorage, per decision), so picking on one page
// shows on the others.
// SECURITY: option names were written by an LLM: text nodes only (h()), never HTML.
import { h, s, api, decisionId } from './shared.js';

const STORE_KEY = `reasonboard:choice:${decisionId}`;

// Whatever happened, the last line says the same: this tab is done, the agent is in the terminal.
const NEXT = 'You can close this tab and continue with the agent in your terminal.';

// The agent wasn't waiting for this click (after Esc, say): it learns of it when the developer
// next writes in its chat.
const PAUSED = () => ['The agent isn’t listening right now. In its terminal, approve its request if it’s asking for permission; if not, say ', h('kbd', {}, 'continue'), ' to it.'];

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
  const confirm = h('button', { type: 'submit', id: 'confirm', class: 'btn btn-primary', disabled: true }, 'Confirm decision');
  const stopLabel = h('span', {}, 'Stop task');
  const stopBtn = h(
    'button',
    { type: 'button', id: 'stop-btn', class: 'btn btn-stop', title: 'Tell the agent to stop working on this task', onclick: () => stop() },
    s('svg', { viewBox: '0 0 24 24', width: '14', height: '14', 'aria-hidden': 'true', class: 'stop-icon' }, s('rect', { x: '4', y: '4', width: '16', height: '16', rx: '3' })),
    stopLabel
  );
  const help = h(
    'p',
    { id: 'bar-help', class: 'bar-help' },
    h('strong', { class: 'bar-help-step' }, 'Final step: '),
    'choose an option here, then click ',
    h('strong', {}, 'Confirm decision'),
    ' to send it to the agent and finish. To end the task without choosing, click ',
    h('strong', {}, 'Stop task'),
    '.'
  );
  const error = h('p', { id: 'bar-error', class: 'bar-error', role: 'alert', hidden: true });
  const inner = h(
    'div',
    { class: 'bar-inner' },
    help,
    h('div', { class: 'bar-choice' }, h('span', { class: 'bar-label', id: 'choice-label' }, 'Your choice'), choice),
    h('div', { class: 'bar-actions' }, stopBtn, confirm),
    error
  );
  // After the decision is sent or the task stopped: what happened, where the developer clicked.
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
      localStorage.setItem(STORE_KEY, JSON.stringify({ optionId: selected }));
    } catch {
      /* private mode or full: the choice just stays on this page */
    }
  };
  window.addEventListener('storage', (e) => {
    if (e.key !== STORE_KEY || e.newValue == null || closed) return;
    const s = load();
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
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    if (selected) send();
  });

  // ---------- finishing: send the decision, or stop the task ----------
  async function send() {
    if (closed || busy) return;
    disarm();
    setBusy(true);
    confirm.textContent = 'Sending…';
    const r = await post('/submit', { optionId: selected }, 'Could not send');
    confirm.textContent = 'Confirm decision';
    if (!r) return;
    const name = options.find((o) => o.id === selected)?.name ?? selected;
    finish(onSent, r.listening ? `Decision sent: ${name}` : `Decision saved: ${name}`, r.listening ? 'The agent has it and is carrying on.' : PAUSED());
  }

  // Two clicks (no browser dialog): the first arms the button for a few seconds, the second stops.
  let armTimer;
  function disarm() {
    clearTimeout(armTimer);
    stopBtn.classList.remove('armed');
    stopLabel.textContent = 'Stop task';
  }
  async function stop() {
    if (closed || busy) return;
    if (!stopBtn.classList.contains('armed')) {
      stopBtn.classList.add('armed');
      stopLabel.textContent = 'Click again to stop';
      armTimer = setTimeout(disarm, 4000);
      return;
    }
    disarm();
    setBusy(true);
    stopLabel.textContent = 'Stopping…';
    const r = await post('/stop', {}, 'Could not stop the task');
    stopLabel.textContent = 'Stop task';
    if (r) finish(onStopped, 'Task stopped', r.listening ? 'The agent was told to stop working on this task.' : 'The agent is busy or paused: it learns this the next time it checks the view. To stop it right away, interrupt it in its terminal.');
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
      error.textContent = `${failed}: ${e.message ?? e}. Try again.`;
      error.hidden = false;
    }
  }

  function setBusy(on) {
    busy = on;
    confirm.disabled = on || !selected;
    choice.disabled = stopBtn.disabled = on;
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
      choice.replaceChildren(h('option', { value: '' }, 'Select an option'), ...opts.map((o, i) => h('option', { value: o.id }, `${i + 1}. ${o.name}`)));
      if (first) {
        set(load().optionId ?? null);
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
