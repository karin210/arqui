import type { ContinueDecision, DecisionRequest } from './schema.js';
import {
  agentCalled,
  applyAgentReply,
  closeFromChat,
  createPending,
  getById,
  pendingDives,
  pendingSuggestions,
  todayPaths,
  unansweredQuestions,
  waitForNext,
  type Outcome,
  type PendingDecision,
  type WaitResult,
} from './store.js';
import { getOrigin, maybeIdleShutdown } from './http.js';
import { listProjectFiles } from './files.js';
import { tryOpenBrowser } from './open.js';

// No timeout by default: discussions can take a while. Set REASONBOARD_TIMEOUT_MS to bring one back: the
// decision settles as "timeout" after the agent has waited that long with no question in between.
export const DEFAULT_TIMEOUT_MS: number | undefined = Number(process.env.REASONBOARD_TIMEOUT_MS) || undefined;
const DEFAULT_HEARTBEAT_MS = 15_000;
// One call waits at most this long, then returns "still waiting" and the agent calls wait_decision
// again: some clients end a tool call after 60 s (Codex's default).
export const WAIT_SLICE_MS = Number(process.env.REASONBOARD_WAIT_SLICE_MS) || 45_000;
// Off by default (0): the agent keeps waiting wherever the developer is, and they press Esc in their
// client to talk to it (the agent tells them so before it starts waiting). Set it to end the wait once
// the developer has been out of the view this long, freeing the agent's chat for them.
export const AWAY_GRACE_MS = Number(process.env.REASONBOARD_AWAY_GRACE_MS) || 0;
// Before the developer has looked at the view at all (it may not have opened, or opened behind
// another window), the wait lasts this long instead.
export const OPEN_GRACE_MS = Number(process.env.REASONBOARD_OPEN_GRACE_MS) || 30_000;

export function formatDuration(ms: number): string {
  return ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : `${Math.round(ms / 60_000)} minutes`;
}

export interface WaitOptions {
  signal?: AbortSignal; // aborts when the client cancels the call (Esc): the decision stays open
  timeoutMs?: number;
  heartbeatMs?: number;
  sliceMs?: number;
  graceMs?: number;
  openMs?: number;
  progress?: (message: string) => void | Promise<void>; // forwarded as MCP progress notifications
}

function safeProgress(opts: WaitOptions) {
  return async (message: string) => {
    try {
      await opts.progress?.(message);
    } catch {
      /* a progress failure must never break the decision */
    }
  };
}

/** Wait for the developer, sending a heartbeat so the client knows we are alive. */
async function waitWithProgress(d: PendingDecision, opts: WaitOptions): Promise<WaitResult> {
  const progress = safeProgress(opts);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (timeoutMs) d.deadline ??= Date.now() + timeoutMs; // kept across "still waiting" and "away"
  const heartbeat = setInterval(() => void progress(`Waiting for the developer in the decision view${d.url ? `: ${d.url}` : '...'}`), opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  heartbeat.unref();
  try {
    const r = await waitForNext(d, {
      signal: opts.signal,
      sliceMs: opts.sliceMs ?? WAIT_SLICE_MS,
      graceMs: opts.graceMs ?? AWAY_GRACE_MS,
      openMs: opts.openMs ?? OPEN_GRACE_MS,
    });
    if (r.status === 'question') d.deadline = undefined; // the developer is active: the clock restarts
    if (r.status !== 'waiting') console.error(`reasonboard: decision ${d.id} -> ${r.status}${r.status === 'away' ? ` (${r.reason})` : ''}`);
    if (d.outcome) maybeIdleShutdown();
    return r;
  } finally {
    clearInterval(heartbeat);
  }
}

/** request_decision: register the decision, open the browser, wait for the developer. */
export async function runDecision(
  request: DecisionRequest,
  opts: WaitOptions & { onReady?: (info: { id: string; token: string; url: string }) => void; projectRoot?: string } = {}
): Promise<{ outcome: WaitResult; decision: PendingDecision }> {
  const decision = createPending(request, undefined, opts.projectRoot);
  const url = `${await getOrigin()}/d/${decision.id}?t=${decision.token}`;
  decision.url = url;
  tryOpenBrowser(url);
  opts.onReady?.({ id: decision.id, token: decision.token, url });
  console.error(`reasonboard: decision ${decision.id} opened`);
  await safeProgress(opts)(`Decision view opened in the browser. If it did not open, visit: ${url} (to talk to the agent before deciding, press Esc)`);
  const outcome = await waitWithProgress(decision, opts);
  return { outcome, decision };
}

/**
 * The deep dives just delivered say they change files that are not in the decision's project: the
 * agent most likely researched another folder than projectRoot. Tell it, so it can tell the developer
 * (the page shows those files as missing).
 */
async function missingFromProject(d: PendingDecision, delivered: NonNullable<ContinueDecision['deepDives']>): Promise<string[]> {
  const paths = [...new Set(delivered.flatMap((x) => todayPaths(x)))]; // only what this call sent: a part does not repeat earlier warnings
  if (!paths.length) return [];
  const tree = await listProjectFiles(d.projectRoot);
  if (tree.source === 'none' || tree.truncated) return [];
  const known = new Set(tree.files);
  const missing = paths.filter((p) => !known.has(p));
  if (!missing.length) return [];
  return [
    `these files from your deep dive are not in the decision's project (${d.projectRoot}): ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}. ` +
      'If you researched another folder, projectRoot does not match it: say so to the developer. Otherwise fix the paths (relative to that folder) in your next deep dive.',
  ];
}

/** continue_decision: deliver answers (+ optional revisions), then wait again. */
export async function continueDecision(
  input: ContinueDecision,
  opts: WaitOptions = {}
): Promise<Result> {
  const d = getById(input.decisionId);
  if (!d) return unknown(input.decisionId);
  agentCalled(d);

  // Lists default to empty: the MCP schema fills them in, direct callers (preview, tests) may not.
  const answers = input.answers ?? [];
  const deepDives = input.deepDives ?? [];
  const suggested = input.suggestedQuestions ?? [];
  const applied = applyAgentReply(d, answers, input.revise, deepDives, suggested);
  if (!applied.ok) return { ok: false, error: `${applied.error}. Nothing was applied; fix it and call continue_decision again.` };
  // Checked alongside the wait (it lists the project's files), so the wait starts at once; its
  // warnings come with this call's result.
  const missingP = missingFromProject(d, deepDives).catch(() => []);
  const withWarnings = async () => [...applied.warnings, ...(await missingP)];

  // The developer may have decided while the agent was researching.
  if (d.outcome) {
    maybeIdleShutdown();
    return { ok: true, outcome: d.outcome, decision: d, warnings: await withWarnings() };
  }

  // Every question, deep dive and suggestion request the agent received must be delivered before it waits again.
  const open = unansweredQuestions(d);
  const dives = pendingDives(d);
  const suggestions = pendingSuggestions(d);
  const anyOpen = open.length || dives.length || suggestions.length;
  if (anyOpen && answers.length === 0 && deepDives.length === 0 && suggested.length === 0) {
    const missing = [
      ...open.map((q) => `question ${q.threadId}`),
      ...dives.map((x) => `deep dive for "${x.optionId}"`),
      ...suggestions.map((x) => `suggested questions for ${x.requestId}`),
    ];
    return {
      ok: false,
      error: `Still open: ${missing.join(', ')}. Call continue_decision with one answer per threadId, one deepDives entry per requested option and one suggestedQuestions entry per requestId.`,
    };
  }
  if (anyOpen) return { ok: true, outcome: { status: 'question', questions: open, dives, suggestions, reminder: true }, decision: d, warnings: await withWarnings() };

  try {
    await safeProgress(opts)('Answer delivered to the decision view.');
    const outcome = await waitWithProgress(d, opts);
    return { ok: true, outcome, decision: d, warnings: await withWarnings() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

type Result = { ok: true; outcome: WaitResult; decision: PendingDecision; warnings: string[] } | { ok: false; error: string };
const unknown = (id: string) => ({ ok: false as const, error: `Unknown or expired decisionId "${id}". Start a new one with request_decision.` });

/** wait_decision: keep waiting (after "still waiting", or when the developer is back in the view). */
export async function waitDecision(decisionId: string, opts: WaitOptions = {}): Promise<Result> {
  const d = getById(decisionId);
  if (!d) return unknown(decisionId);
  agentCalled(d);
  // What the agent already received must be delivered first: remind it instead of waiting.
  const open = unansweredQuestions(d);
  const dives = pendingDives(d);
  const suggestions = pendingSuggestions(d);
  if (!d.outcome && (open.length || dives.length || suggestions.length))
    return { ok: true, outcome: { status: 'question', questions: open, dives, suggestions, reminder: true }, decision: d, warnings: [] };
  try {
    return { ok: true, outcome: await waitWithProgress(d, opts), decision: d, warnings: [] };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** close_decision: the developer decided (or declined) in the chat and confirmed the view can close. */
export function closeDecision(input: {
  decisionId: string;
  optionId?: string;
  declined?: boolean;
  developerWords: string;
  rationale?: string;
}): { ok: true; outcome: Outcome; already: boolean; decision: PendingDecision } | { ok: false; error: string } {
  const d = getById(input.decisionId);
  if (!d) return unknown(input.decisionId);
  const r = closeFromChat(d, input);
  if (!r.ok) return r;
  if (!r.already) console.error(`reasonboard: decision ${d.id} -> ${r.outcome.status} (in chat)`);
  maybeIdleShutdown();
  return { ...r, decision: d };
}
