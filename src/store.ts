import { randomBytes, timingSafeEqual } from 'node:crypto';
import { BLOCKS, MAX_DIVE_BLOCKS, MAX_DIVE_SECTIONS, parseBlockData, validateDive, type BlockKind, type DeepDive, type DeepDiveInput } from './blocks.js';
import { DEFAULT_ROOT } from './files.js';
import { DecisionRequest, expandTopology, type ContinueDecision, type DeveloperMessage, type MessagePage, type MessageReference, type WithdrawMessage } from './schema.js';

// In-memory store of open decisions and their discussion threads.
//
// Lifecycle: a decision is OPEN until it settles exactly once (first outcome wins).
// While open, the agent is either WAITING (blocked in a tool call, `waiter` set), WORKING (the
// tool returned a question; the agent is researching an answer) or AWAY (the wait ended because
// the developer left the view for the chat, where they may answer instead; `away` set).
// Developer messages posted while the agent works or is away are queued and delivered on its next call.
//
// A wait never blocks for long: it ends after a slice ("still waiting": the agent calls again, which
// keeps every call under a client's tool-call timeout) or as soon as the developer has been out of
// the view for a few seconds, which frees the agent's chat in any client.

const IDLE_TTL_MS = 2 * 60 * 60 * 1000; // an open decision nobody touches for 2h is dropped (never while the agent waits)
const SETTLED_GRACE_MS = 10 * 60 * 1000; // keep a settled decision so open tabs can show its final state
export const MAX_QUESTIONS = 12; // guardrail: developer messages per decision
export const MAX_TOPICS = 8; // guardrail: topics (panel tabs) per decision
export const MAX_SUGGESTION_REQUESTS = 20; // guardrail: context picks the agent writes questions for

// Where the developer gave the outcome: a click in the view, or an answer in the agent's chat
// (recorded by close_decision after they confirmed it).
export type Via = 'view' | 'chat';
export type Outcome =
  | { status: 'decided'; optionId: string; rationale?: string; record?: false; decidedAt: number; via: Via; developerWords?: string }
  | { status: 'cancelled'; via: 'chat'; developerWords?: string } // the developer declined to choose, in the agent's chat
  | { status: 'stopped' } // the developer stopped the whole task ("Stop task")
  | { status: 'timeout' }; // only if REASONBOARD_TIMEOUT_MS is set

// Why a wait ended without the developer acting: they left the view, never looked at it, or the
// agent's call was cancelled (Esc). The decision stays open in all three.
export type AwayReason = 'left' | 'not-opened' | 'detached';
export type Released = { status: 'waiting' } | { status: 'away'; reason: AwayReason };

export interface Question {
  threadId: string;
  topic: string;
  autoTopic: boolean; // the agent may rename it
  text: string;
  references: MessageReference[]; // what "Reference: #<key>" lines in the text point at
  page?: MessagePage; // where the developer was when they wrote (the latest message)
}
export interface DiveAsk {
  optionId: string;
  name: string;
  sectionsSent?: number; // a deep dive in parts: how many sections the page already shows
}
// The developer pointed at something with the context picker: the agent suggests questions about it.
export interface SuggestionAsk {
  requestId: string;
  context: string; // the picker's line: [where] “what it says”
}
export type QuestionResult = { status: 'question'; questions: Question[]; dives: DiveAsk[]; suggestions: SuggestionAsk[]; reminder: boolean };
export type WaitResult = Outcome | QuestionResult | Released;

export interface Message {
  id: string; // "m1", "m2"...
  from: 'developer' | 'agent';
  text: string;
  at: number;
  delivered: boolean; // developer messages: has the agent received it yet?
  withdrawn?: boolean; // developer cancelled it after the agent received it
  references?: MessageReference[]; // developer messages: what its "Reference: #<key>" lines point at
  page?: MessagePage; // developer messages: the page they wrote it on
}
export interface Thread {
  id: string; // "t1", "t2"...
  topic: string;
  topicAuto: boolean; // generated from the question; the agent may rename it once
  createdAt: number;
  messages: Message[];
}
export interface Dive {
  optionId: string;
  requestedAt: number;
  delivered: boolean; // has the agent received the request?
  readyAt?: number; // when its data last changed (each part of a deep dive in parts)
  data?: DeepDive;
  partial?: boolean; // the agent sent a part (more: true): more sections follow
}
export interface SuggestionRequest {
  id: string; // "s1", "s2"...
  context: string;
  at: number;
  delivered: boolean; // has the agent received it?
  questions?: string[]; // the agent's suggestions
  superseded?: boolean; // a newer pick replaced it before the agent answered: its answer is dropped
}
export interface Revision {
  at: number;
  round: number;
  added: string[];
  updated: string[];
  recommendationChanged: boolean;
  threadIds: string[]; // the answers this revision came with
}

export interface PendingDecision {
  id: string; // 16 hex chars, goes in the URL path
  token: string; // 192-bit secret, required for every browser access
  request: DecisionRequest; // current version (revisions applied)
  originalRequest: DecisionRequest; // as first sent
  projectRoot: string; // the project the decision is about: deep dives read its files, editor links open them
  createdAt: number;
  expiresAt: number;
  deadline?: number; // only when a timeout is configured
  outcome?: Outcome;
  threads: Thread[];
  revisions: Revision[];
  dives: Dive[];
  suggestionRequests: SuggestionRequest[];
  suggestionSeq: number;
  catalogSent?: boolean; // the block catalog went out with an earlier deep-dive request
  rounds: number; // question deliveries to the agent
  questionsAsked: number;
  threadSeq: number;
  messageSeq: number;
  version: number; // bumped on every change; the page re-renders when it moves
  waiter?: (r: WaitResult) => void; // the agent's blocked tool call, if any
  url?: string; // the page's address, for results that hand it to the developer
  showDiagram: boolean; // show the topology diagram even where the overview does not place it (showsDiagram)
  linkGiven?: boolean; // the agent was told to write that address in its chat
  // Presence: is the developer in the view? Each open page (decision or deep dive) reports its focus.
  tabs: Map<string, { focused: boolean; at: number }>;
  presentAt?: number; // the last time a page of this decision had the developer's focus
  away?: AwayReason; // the last wait ended without the developer acting (cleared when a wait starts)
  rewaitUntil?: number; // a wait just returned "still waiting": the agent is about to call again
  silent?: boolean; // the agent should have called again by now: its client may be asking for permission
}

const pending = new Map<string, PendingDecision>();

/** Without a section of the agent's below the cards, a diagram it sent is shown anyway; otherwise only where it is placed. */
const showsDiagram = (overview: DecisionRequest['overview']) => !overview?.some((sec) => sec.placement !== 'before');

export function createPending(request: DecisionRequest, ttlMs = IDLE_TTL_MS, projectRoot = DEFAULT_ROOT): PendingDecision {
  sweep();
  const now = Date.now();
  const d: PendingDecision = {
    id: randomBytes(8).toString('hex'),
    token: randomBytes(24).toString('base64url'),
    request,
    originalRequest: request,
    showDiagram: showsDiagram(request.overview),
    projectRoot,
    createdAt: now,
    expiresAt: now + ttlMs,
    threads: [],
    revisions: [],
    dives: [],
    suggestionRequests: [],
    suggestionSeq: 0,
    rounds: 0,
    questionsAsked: 0,
    threadSeq: 0,
    messageSeq: 0,
    version: 0,
    tabs: new Map(),
  };
  pending.set(d.id, d);
  return d;
}

/** Browser access: the id must exist, not be expired, AND the token must match. */
export function getAuthorized(id: string, token: string | null | undefined): PendingDecision | undefined {
  sweep();
  const d = pending.get(id);
  if (!d || !token) return undefined;
  const a = Buffer.from(token);
  const b = Buffer.from(d.token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
  return d;
}

/** Agent access (inside the MCP process, already trusted): by id only. */
export function getById(id: string): PendingDecision | undefined {
  sweep();
  return pending.get(id);
}

/** Is any decision still waiting for an outcome? (used to shut the HTTP server down when idle) */
export function hasOpenDecisions(): boolean {
  sweep();
  for (const d of pending.values()) if (!d.outcome) return true;
  return false;
}

function touch(d: PendingDecision): void {
  d.version++;
  if (!d.outcome) d.expiresAt = Math.max(d.expiresAt, Date.now() + IDLE_TTL_MS);
}

// ---------- presence ----------

const PRESENCE_STALE_MS = 8_000; // a focused page reports at least every 2 s (it polls)
const MAX_TABS = 32;

/** A page reports whether it has the developer's focus (on every poll, and at once when it changes). */
export function reportPresence(d: PendingDecision, tabId: string, focused: boolean): void {
  const now = Date.now();
  const wasPresent = isPresent(d, now);
  d.tabs.delete(tabId); // re-insert: the map stays ordered by the last report
  d.tabs.set(tabId, { focused, at: now });
  if (d.tabs.size > MAX_TABS) d.tabs.delete(d.tabs.keys().next().value!);
  if (focused || wasPresent) d.presentAt = now; // leaving: the grace period starts now
}

/** Is the developer in the view right now (some page of this decision focused, and still reporting)? */
export function isPresent(d: PendingDecision, now = Date.now()): boolean {
  for (const t of d.tabs.values()) if (t.focused && now - t.at < PRESENCE_STALE_MS) return true;
  return false;
}

/** Settle a decision. Returns false if it was already settled (first outcome wins). */
export function settle(d: PendingDecision, outcome: Outcome): boolean {
  if (d.outcome) return false;
  d.outcome = outcome;
  d.expiresAt = Date.now() + SETTLED_GRACE_MS;
  d.version++;
  d.waiter?.(outcome);
  return true;
}

// Developer messages after the agent's last answer that were not cancelled.
function openMessages(t: Thread): Message[] {
  const lastAgent = t.messages.map((m) => m.from).lastIndexOf('agent');
  return t.messages.slice(lastAgent + 1).filter((m) => m.from === 'developer' && !m.withdrawn);
}
function lastAgentIndex(t: Thread): number {
  return t.messages.map((m) => m.from).lastIndexOf('agent');
}

export type ThreadState = 'queued' | 'answering' | 'answered';
export function threadState(t: Thread): ThreadState {
  const open = openMessages(t);
  if (!open.length) return 'answered';
  return open.some((m) => m.delivered) ? 'answering' : 'queued';
}

// A line the context picker adds to a message: the element itself travels in `references`.
const REFERENCE_LINE = /^Reference: #\d{1,6}\s*$/gm;

/** A short title from the first sentence of the question, cut at a word boundary. */
export function autoTopic(text: string): string {
  const first = text.split('\n')[0]!.split(/(?<=[.?!])\s/)[0]!.replace(/\s+/g, ' ').trim();
  if (first.length <= 48) return first;
  const cut = first.slice(0, 46);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : 46).replace(/[\s,;:.-]+$/, '')}…`;
}

// ---------- developer side ----------

export function addDeveloperMessage(
  d: PendingDecision,
  m: DeveloperMessage
): { threadId: string; messageId: string } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  if (d.questionsAsked >= MAX_QUESTIONS) return { error: `question limit reached (${MAX_QUESTIONS})`, status: 429 };
  const now = Date.now();
  let t: Thread | undefined;
  if (m.threadId) {
    t = d.threads.find((x) => x.id === m.threadId);
    if (!t) return { error: 'unknown thread', status: 400 };
  } else {
    if (d.threads.length >= MAX_TOPICS) return { error: `topic limit reached (${MAX_TOPICS})`, status: 429 };
    // Named from the question, not from its "Reference: #<key>" lines (or, with nothing else, from what it points at).
    const own = m.text.replace(REFERENCE_LINE, '').trim();
    t = { id: `t${++d.threadSeq}`, topic: m.topic ?? autoTopic(own || m.references?.[0]?.context || m.text), topicAuto: !m.topic, createdAt: now, messages: [] };
    d.threads.push(t);
  }
  const msg: Message = { id: `m${++d.messageSeq}`, from: 'developer', text: m.text, at: now, delivered: false };
  if (m.references?.length) msg.references = m.references;
  // A deep dive of an option that is not (or no longer) in the decision counts as the decision page.
  const page = m.page;
  if (page) msg.page = page.kind === 'dive' && !d.request.options.some((o) => o.id === page.optionId) ? { kind: 'decision' } : page;
  t.messages.push(msg);
  d.questionsAsked++;
  touch(d);
  if (d.waiter) {
    const q = deliverQueued(d);
    if (q) d.waiter(q);
  }
  return { threadId: t.id, messageId: msg.id };
}

/**
 * Cancel a developer message that has not been answered yet.
 * Not delivered yet -> removed entirely (and its question refunded; an emptied topic disappears).
 * Already delivered -> marked withdrawn; the agent's answer to it will be dropped.
 */
export function withdrawMessage(
  d: PendingDecision,
  w: WithdrawMessage
): { removed: boolean; text: string; references: MessageReference[]; threadRemoved: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  const t = d.threads.find((x) => x.id === w.threadId);
  if (!t) return { error: 'unknown thread', status: 400 };
  const idx = t.messages.findIndex((m) => m.id === w.messageId);
  const m = t.messages[idx];
  if (!m || m.from !== 'developer') return { error: 'unknown message', status: 400 };
  if (m.withdrawn) return { error: 'message already cancelled', status: 409 };
  if (idx < lastAgentIndex(t)) return { error: 'message already answered', status: 409 };

  let threadRemoved = false;
  if (!m.delivered) {
    t.messages.splice(idx, 1);
    d.questionsAsked--;
    if (!t.messages.length) {
      d.threads.splice(d.threads.indexOf(t), 1);
      threadRemoved = true;
    }
  } else {
    m.withdrawn = true;
  }
  touch(d);
  return { removed: !m.delivered, text: m.text, references: m.references ?? [], threadRemoved };
}

const diveAsk = (d: PendingDecision, x: Dive): DiveAsk => ({
  optionId: x.optionId,
  name: d.request.options.find((o) => o.id === x.optionId)?.name ?? x.optionId,
  ...(x.partial && x.data ? { sectionsSent: x.data.sections.length } : {}),
});

/** The developer asks for a deep dive of one option. Idempotent: asking twice is a no-op. */
export function addDiveRequest(d: PendingDecision, optionId: string): { created: boolean } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  if (!d.request.options.some((o) => o.id === optionId)) return { error: 'unknown option', status: 400 };
  if (d.dives.some((x) => x.optionId === optionId)) return { created: false };
  d.dives.push({ optionId, requestedAt: Date.now(), delivered: false });
  touch(d);
  if (d.waiter) {
    const q = deliverQueued(d);
    if (q) d.waiter(q);
  }
  return { created: true };
}

/**
 * The developer pointed at something and wants suggested questions about it. Only the latest pick
 * matters: an earlier one the agent hasn't answered yet is superseded (dropped if still queued).
 */
export function addSuggestionRequest(d: PendingDecision, context: string): { requestId: string } | { error: string; status: number } {
  if (d.outcome) return { error: 'decision already closed', status: 409 };
  if (d.suggestionSeq >= MAX_SUGGESTION_REQUESTS) return { error: `suggestion limit reached (${MAX_SUGGESTION_REQUESTS})`, status: 429 };
  d.suggestionRequests = d.suggestionRequests.filter((x) => x.delivered); // a queued one is simply replaced
  for (const x of d.suggestionRequests) if (!x.questions) x.superseded = true;
  const r: SuggestionRequest = { id: `s${++d.suggestionSeq}`, context, at: Date.now(), delivered: false };
  d.suggestionRequests.push(r);
  if (d.suggestionRequests.length > 8) d.suggestionRequests.splice(0, d.suggestionRequests.length - 8);
  touch(d);
  if (d.waiter) {
    const q = deliverQueued(d);
    if (q) d.waiter(q);
  }
  return { requestId: r.id };
}

/** Suggestion requests the agent received but has not answered yet. */
export function pendingSuggestions(d: PendingDecision): SuggestionAsk[] {
  return d.suggestionRequests.filter((x) => x.delivered && !x.questions && !x.superseded).map((x) => ({ requestId: x.id, context: x.context }));
}

/** Deep dives the agent received but has not delivered yet. */
export function pendingDives(d: PendingDecision): DiveAsk[] {
  return d.dives.filter((x) => x.delivered && (!x.data || x.partial)).map((x) => diveAsk(d, x));
}

/** Hand every not-yet-delivered developer message to the agent, grouped by thread. */
function deliverQueued(d: PendingDecision): QuestionResult | null {
  const questions: Question[] = [];
  for (const t of d.threads) {
    const fresh = t.messages.filter((m) => m.from === 'developer' && !m.delivered && !m.withdrawn);
    if (!fresh.length) continue;
    fresh.forEach((m) => (m.delivered = true));
    questions.push({
      threadId: t.id,
      topic: t.topic,
      autoTopic: t.topicAuto,
      text: fresh.map((m) => m.text).join('\n\n'),
      references: fresh.flatMap((m) => m.references ?? []),
      ...(fresh.at(-1)!.page ? { page: fresh.at(-1)!.page } : {}),
    });
  }
  const freshDives = d.dives.filter((x) => !x.delivered && !x.data);
  freshDives.forEach((x) => (x.delivered = true));
  const dives = freshDives.map((x) => diveAsk(d, x));
  const freshSuggestions = d.suggestionRequests.filter((x) => !x.delivered);
  freshSuggestions.forEach((x) => (x.delivered = true));
  const suggestions = freshSuggestions.map((x) => ({ requestId: x.id, context: x.context }));
  if (!questions.length && !dives.length && !suggestions.length) return null;
  d.rounds++;
  touch(d);
  return { status: 'question', questions, dives, suggestions, reminder: false };
}

/** Questions the agent received but has not answered yet (cancelled ones excluded). */
export function unansweredQuestions(d: PendingDecision): Question[] {
  return d.threads
    .filter((t) => threadState(t) === 'answering')
    .map((t) => {
      const asked = openMessages(t).filter((m) => m.delivered);
      return {
        threadId: t.id,
        topic: t.topic,
        autoTopic: t.topicAuto,
        text: asked.map((m) => m.text).join('\n\n'),
        references: asked.flatMap((m) => m.references ?? []),
        ...(asked.at(-1)?.page ? { page: asked.at(-1)!.page } : {}),
      };
    });
}

// ---------- agent side ----------

export interface WaitTiming {
  signal?: AbortSignal; // the agent's call was cancelled (Esc): the decision stays open
  sliceMs: number; // the longest one call waits: then "still waiting"
  graceMs: number; // how long the developer may be out of the view before the wait ends; 0 = never
  openMs: number; // before the developer has been in the view at all: how long to wait for them
}
// After "still waiting", the page keeps showing "agent waiting" this long. After a question, the agent may
// work this long before the page suggests looking at its terminal. (The variables are for the tests.)
const REWAIT_MS = Number(process.env.REASONBOARD_REWAIT_MS) || 15_000;
const BUSY_MS = Number(process.env.REASONBOARD_BUSY_MS) || 60_000;

const callTimers = new WeakMap<PendingDecision, NodeJS.Timeout>();

/**
 * The agent's next call is due. reasonBoard can't see its client's permission prompts: a call that doesn't
 * come is the only sign of one, and looks the same as an agent that ended its turn or is still
 * researching. So the page says where to look, without claiming to know which it is.
 */
function expectCall(d: PendingDecision, ms: number, paused: boolean): void {
  clearTimeout(callTimers.get(d));
  const timer = setTimeout(() => {
    if (d.waiter || d.outcome) return;
    d.silent = true;
    if (paused) {
      d.rewaitUntil = undefined;
      d.away = 'detached';
    }
    touch(d);
  }, ms);
  timer.unref();
  callTimers.set(d, timer);
}

/** The agent called a tool for this decision: it is there, whatever the page was saying. */
export function agentCalled(d: PendingDecision): void {
  if (d.silent || d.away) d.version++;
  d.silent = undefined;
  d.away = undefined;
  d.rewaitUntil = undefined;
  if (!d.outcome) expectCall(d, BUSY_MS, false); // if this call returns without waiting, the next one is due
}

/**
 * Wait until the developer does something (decides, dismisses, stops, asks), leaves the view, or the
 * slice runs out. Queued questions and an outcome reached while the agent was away return at once.
 * The optional timeout (d.deadline) settles the decision.
 */
export function waitForNext(d: PendingDecision, t: WaitTiming): Promise<WaitResult> {
  if (d.outcome) return Promise.resolve(d.outcome);
  const queued = deliverQueued(d);
  if (queued) return Promise.resolve(queued);
  if (d.waiter) return Promise.reject(new Error('another call is already waiting on this decision'));

  return new Promise((resolve) => {
    const started = Date.now();
    let release: Released | undefined;
    const check = () => {
      const now = Date.now();
      if (isPresent(d, now)) d.presentAt = now;
      if (d.deadline && now >= d.deadline) return void settle(d, { status: 'timeout' });
      // graceMs 0: leaving the view never ends the wait (REASONBOARD_AWAY_GRACE_MS is off by default)
      const gone = d.presentAt === undefined ? now - d.createdAt >= t.openMs : t.graceMs > 0 && now - d.presentAt >= t.graceMs;
      if (gone) return end({ status: 'away', reason: d.presentAt === undefined ? 'not-opened' : 'left' });
      if (now - started >= t.sliceMs) end({ status: 'waiting' });
    };
    const end = (r: Released) => {
      release = r;
      d.waiter?.(r);
    };
    const onAbort = () => end({ status: 'away', reason: 'detached' });
    const timer = setInterval(check, Math.max(20, Math.min(250, (t.graceMs || Infinity) / 3, t.sliceMs / 3)));
    d.waiter = (r) => {
      clearInterval(timer);
      t.signal?.removeEventListener('abort', onAbort);
      d.waiter = undefined;
      if (r === release && r.status === 'away') d.away = r.reason;
      if (r === release && r.status === 'waiting') {
        d.rewaitUntil = Date.now() + REWAIT_MS;
        expectCall(d, REWAIT_MS, true);
      } else if (r.status === 'question') expectCall(d, BUSY_MS, false);
      else clearTimeout(callTimers.get(d)); // it's over, or the agent was told to stop waiting
      touch(d);
      resolve(r);
    };
    d.away = undefined;
    d.silent = undefined;
    d.rewaitUntil = undefined;
    d.version++; // the page shows "agent waiting" now
    if (t.signal?.aborted) onAbort();
    else {
      t.signal?.addEventListener('abort', onAbort, { once: true });
      check();
    }
  });
}

/**
 * The developer decided (or declined) in the agent's chat instead of the view, and confirmed that the
 * view can close. First outcome wins: if the view already settled it, that outcome is returned.
 */
export function closeFromChat(
  d: PendingDecision,
  c: { optionId?: string; declined?: boolean; developerWords: string; rationale?: string }
): { ok: true; outcome: Outcome; already: boolean } | { ok: false; error: string } {
  if (d.outcome) return { ok: true, outcome: d.outcome, already: true };
  const words = c.developerWords.trim();
  if (c.declined) settle(d, { status: 'cancelled', via: 'chat', developerWords: words });
  else {
    if (!d.request.options.some((o) => o.id === c.optionId))
      return { ok: false, error: `"${c.optionId}" is not an option id of this decision (${d.request.options.map((o) => o.id).join(', ')})` };
    settle(d, { status: 'decided', optionId: c.optionId!, rationale: c.rationale?.trim() || undefined, decidedAt: Date.now(), via: 'chat', developerWords: words });
  }
  return { ok: true, outcome: d.outcome!, already: false };
}

/**
 * Record the agent's answers, optional revisions and deep dives. All-or-nothing on errors: if
 * anything is invalid, nothing is applied. Guardrails: options can be updated (patched) or added,
 * never removed; the merged request must still pass the full DecisionRequest validation. Answers
 * to questions the developer cancelled are dropped (with a warning), not shown. Deep dives are
 * validated block by block; an error carries the format of the kinds that failed.
 */
export function applyAgentReply(
  d: PendingDecision,
  answers: ContinueDecision['answers'],
  revise: ContinueDecision['revise'],
  deepDives: DeepDiveInput[] = [],
  suggested: ContinueDecision['suggestedQuestions'] = []
): { ok: true; warnings: string[] } | { ok: false; error: string } {
  const warnings: string[] = [];
  const suggestionsIn: { r: SuggestionRequest; questions: string[] }[] = [];
  for (const sq of suggested) {
    const r = d.suggestionRequests.find((x) => x.id === sq.requestId);
    if (!r && Number(sq.requestId.slice(1)) > d.suggestionSeq) return { ok: false, error: `unknown requestId "${sq.requestId}"` };
    if (!r || r.superseded) continue; // the developer picked something else since: nobody is waiting for these
    suggestionsIn.push({ r, questions: sq.questions });
  }
  const accepted: { t: Thread; a: ContinueDecision['answers'][number] }[] = [];
  for (const a of answers) {
    const t = d.threads.find((x) => x.id === a.threadId);
    if (!t) return { ok: false, error: `unknown threadId "${a.threadId}"` };
    const sinceAnswer = t.messages.slice(lastAgentIndex(t) + 1).filter((m) => m.from === 'developer');
    if (threadState(t) !== 'answering' && sinceAnswer.length > 0 && sinceAnswer.every((m) => m.withdrawn)) {
      warnings.push(`The developer cancelled the question in ${a.threadId}, so your answer was not shown. Do not repeat it.`);
      continue;
    }
    if (threadState(t) !== 'answering') warnings.push(`Thread ${a.threadId} had no open question; your answer was added anyway.`);
    if (a.topic && !t.topicAuto) warnings.push(`The developer named topic ${a.threadId} themselves, so it was not renamed.`);
    accepted.push({ t, a });
  }

  let next: DecisionRequest | undefined;
  let added: string[] = [];
  let updated: string[] = [];
  // direct callers (preview, tests) may leave the lists out: the MCP schema fills them in
  if (revise) revise = { ...revise, updateOptions: revise.updateOptions ?? [], addOptions: revise.addOptions ?? [] };
  const wantsRevision = !!revise && (revise.updateOptions.length > 0 || revise.addOptions.length > 0 || !!revise.recommendation || !!revise.overview || !!revise.addOverview?.length);
  if (wantsRevision && d.outcome) {
    warnings.push('The decision is already closed, so the revisions were not applied.');
  } else if (wantsRevision && revise) {
    const ids = new Set(d.request.options.map((o) => o.id));
    for (const o of revise.updateOptions)
      if (!ids.has(o.id)) return { ok: false, error: `updateOptions: "${o.id}" is not an existing option id (use addOptions for new ones)` };
    for (const o of revise.addOptions)
      if (ids.has(o.id)) return { ok: false, error: `addOptions: "${o.id}" already exists (use updateOptions to change it)` };
    // A patch replaces only the fields it carries.
    const byId = new Map(revise.updateOptions.map((o) => [o.id, Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))]));
    const merged = {
      ...d.request,
      options: [...d.request.options.map((o) => (byId.has(o.id) ? { ...o, ...byId.get(o.id) } : o)), ...revise.addOptions],
      recommendation: revise.recommendation ?? d.request.recommendation,
      // addOverview appends to the overview (the new one, if this revision also replaces it)
      overview: revise.addOverview?.length ? [...(revise.overview ?? d.request.overview ?? []), ...revise.addOverview] : (revise.overview ?? d.request.overview),
    };
    const parsed = DecisionRequest.safeParse(merged);
    if (!parsed.success)
      return {
        ok: false,
        error: 'revision is invalid: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      };
    next = parsed.data;
    updated = [...byId.keys()];
    added = revise.addOptions.map((o) => o.id);
  }

  const optionIds = new Set((next ?? d.request).options.map((o) => o.id));
  for (const dd of deepDives)
    if (!optionIds.has(dd.optionId)) return { ok: false, error: `deepDives: "${dd.optionId}" is not an option id` };

  const dives: DeepDive[] = [];
  const diveErrors: string[] = [];
  const failedKinds = new Set<BlockKind>();
  deepDives.forEach((dd, i) => {
    const v = validateDive(dd, `deepDives[${i}]`);
    if (v.ok) dives.push(v.dive);
    else {
      diveErrors.push(...v.errors);
      v.kinds.forEach((k) => failedKinds.add(k));
    }
  });
  if (diveErrors.length)
    return {
      ok: false,
      error:
        `invalid deep dive: ${diveErrors.slice(0, 12).join('; ')}\n` +
        [...failedKinds].map((k) => `Format of ${k}: ${BLOCKS[k].spec}`).join('\n'),
    };
  // A part continues the page the agent already started (more: true earlier), and `add` extends a page
  // already shown; the limits hold for the whole page.
  for (const dd of dives) {
    const existing = d.dives.find((x) => x.optionId === dd.optionId && x.data);
    if (dd.add && !existing) return { ok: false, error: `deepDives "${dd.optionId}": add needs a deep dive already shown for it; send the whole page instead` };
    const started = existing && (existing.partial || dd.add) ? existing.data : undefined;
    if (!started && !dd.benefits.length) return { ok: false, error: `deepDives "${dd.optionId}": benefits are required in the first part` };
    const sections = [...(started?.sections ?? []), ...dd.sections];
    const blocks = sections.flatMap((s) => s.blocks);
    if (sections.length > MAX_DIVE_SECTIONS)
      return { ok: false, error: `deepDives "${dd.optionId}": at most ${MAX_DIVE_SECTIONS} sections in the whole page (${sections.length} with the earlier parts)` };
    if (blocks.length > MAX_DIVE_BLOCKS)
      return { ok: false, error: `deepDives "${dd.optionId}": at most ${MAX_DIVE_BLOCKS} blocks in the whole page (${blocks.length} with the earlier parts): keep what matters most` };
    if (blocks.filter((b) => b.kind === 'files').length > 1) return { ok: false, error: `deepDives "${dd.optionId}": at most one "files" block in the whole page` };
  }

  // commit
  const now = Date.now();
  for (const { r, questions } of suggestionsIn) r.questions = questions;
  for (const { more, add, ...dd } of dives) {
    const existing = d.dives.find((x) => x.optionId === dd.optionId);
    const started = existing?.partial || add ? existing?.data : undefined;
    const data: DeepDive = started ? { ...started, benefits: dd.benefits.length ? dd.benefits : started.benefits, sections: [...started.sections, ...dd.sections] } : dd;
    if (existing) Object.assign(existing, { data, readyAt: now, delivered: true, partial: !!more });
    else d.dives.push({ optionId: dd.optionId, requestedAt: now, delivered: true, readyAt: now, data, partial: !!more });
  }
  for (const { t, a } of accepted) {
    t.messages.push({ id: `m${++d.messageSeq}`, from: 'agent', text: a.answer, at: now, delivered: true });
    if (a.topic && t.topicAuto) {
      t.topic = a.topic;
      t.topicAuto = false;
    }
  }
  if (next) {
    d.request = next;
    if (revise?.overview) d.showDiagram = showsDiagram(revise.overview); // sections only added leave the diagram as it was
    d.revisions.push({
      at: now,
      round: d.rounds,
      added,
      updated,
      recommendationChanged: !!revise?.recommendation,
      threadIds: accepted.map(({ a }) => a.threadId),
    });
  }
  touch(d);
  return { ok: true, warnings };
}

/** What the page receives. */
export function snapshot(d: PendingDecision) {
  return {
    id: d.id,
    version: d.version,
    status: d.outcome?.status ?? 'pending',
    closedVia: d.outcome && 'via' in d.outcome ? d.outcome.via : null,
    decidedOptionId: d.outcome?.status === 'decided' ? d.outcome.optionId : null,
    agentWaiting: !!d.waiter || (!d.outcome && (d.rewaitUntil ?? 0) > Date.now()),
    agentAway: !d.waiter && !d.outcome && !!d.away,
    agentSilent: !d.waiter && !d.outcome && !!d.silent,
    deadline: d.waiter && d.deadline ? d.deadline : null,
    questionsAsked: d.questionsAsked,
    maxQuestions: MAX_QUESTIONS,
    maxTopics: MAX_TOPICS,
    request: { ...pageRequest(d.request), showDiagram: d.showDiagram },
    revisions: d.revisions,
    threads: d.threads.map((t) => ({ id: t.id, topic: t.topic, topicAuto: t.topicAuto, state: threadState(t), messages: t.messages })),
    // the latest picks, so the tab that made one can show the agent's suggestions
    questionSuggestions: d.suggestionRequests.map((x) => ({
      requestId: x.id,
      status: x.questions ? 'ready' : x.superseded ? 'superseded' : x.delivered ? 'writing' : 'queued',
      questions: x.questions ?? [],
    })),
    dives: d.dives.map((x) => ({
      optionId: x.optionId,
      status: x.data ? (x.partial ? 'partial' : 'ready') : x.delivered ? 'preparing' : 'queued',
      readyAt: x.readyAt ?? null,
      data: x.data ?? null,
    })),
  };
}

/** The request as the page draws it: option topologies expanded to full graphs, block defaults applied. */
function pageRequest(r: DecisionRequest) {
  return {
    ...r,
    options: r.options.map((o) => ({ ...o, topology: o.topology ? expandTopology(r.currentTopology, o.topology) : undefined })),
    overview: r.overview?.map((sec) => ({
      ...sec,
      blocks: sec.blocks.map((b) => ({
        ...b,
        data: b.data === undefined ? undefined : parseBlockData(b.kind, b.data),
        perOption: b.perOption ? Object.fromEntries(Object.entries(b.perOption).map(([k, v]) => [k, parseBlockData(b.kind, v)])) : undefined,
      })),
    })),
  };
}

/** The "today" paths of the files a deep dive (or a part of one) shows: what it edits, moves or removes. */
export function todayPaths(data: { sections: { blocks: { kind: string; data: unknown }[] }[] } | undefined): string[] {
  const out: string[] = [];
  for (const sec of data?.sections ?? [])
    for (const b of sec.blocks)
      if (b.kind === 'files')
        for (const c of b.data as { path: string; from?: string; status: string }[])
          if (c.status !== 'new') out.push(c.status === 'moved' || c.status === 'moved-edited' ? c.from! : c.path);
  return out;
}

/** The "today" paths of every file a ready deep dive shows (the only files the page may read). */
export function diveFilePaths(d: PendingDecision): Set<string> {
  return new Set(d.dives.flatMap((x) => todayPaths(x.data)));
}

/** Make every page re-fetch (e.g. after the editor for links changed). */
export function bumpAll(): void {
  for (const d of pending.values()) d.version++;
}

export function removePending(id: string): void {
  pending.delete(id);
}

// Expiry is checked lazily on access: no timers keeping the process alive.
function sweep(): void {
  const now = Date.now();
  for (const [id, d] of pending) if (!d.waiter && d.expiresAt <= now) pending.delete(id);
}
