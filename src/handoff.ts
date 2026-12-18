import type { ContinueDecision, DecisionRequest } from './schema.js';
import {
  applyAgentReply,
  createPending,
  getById,
  pendingDives,
  unansweredQuestions,
  waitForNext,
  type PendingDecision,
  type WaitResult,
} from './store.js';
import { getOrigin, maybeIdleShutdown } from './http.js';
import { tryOpenBrowser } from './open.js';

// No timeout by default: discussions can take a while, and Esc in the client still aborts.
// Set ARQUI_TIMEOUT_MS to bring one back (applies to each wait for the developer).
export const DEFAULT_TIMEOUT_MS: number | undefined = Number(process.env.ARQUI_TIMEOUT_MS) || undefined;
const DEFAULT_HEARTBEAT_MS = 15_000;

export function formatDuration(ms: number): string {
  return ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : `${Math.round(ms / 60_000)} minutes`;
}

export interface WaitOptions {
  signal?: AbortSignal; // aborts when the client cancels the call or disconnects
  timeoutMs?: number;
  heartbeatMs?: number;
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
  d.deadline = timeoutMs ? Date.now() + timeoutMs : undefined;
  const heartbeat = setInterval(() => void progress('Waiting for the developer...'), opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  heartbeat.unref();
  try {
    const r = await waitForNext(d, { signal: opts.signal, timeoutMs });
    console.error(`arqui: decision ${d.id} -> ${r.status}`);
    if (r.status !== 'question') maybeIdleShutdown();
    return r;
  } finally {
    clearInterval(heartbeat);
  }
}

/** request_decision: register the decision, open the browser, wait for the developer. */
export async function runDecision(
  request: DecisionRequest,
  opts: WaitOptions & { onReady?: (info: { id: string; token: string; url: string }) => void } = {}
): Promise<{ outcome: WaitResult; decision: PendingDecision }> {
  const decision = createPending(request);
  const url = `${await getOrigin()}/d/${decision.id}?t=${decision.token}`;
  tryOpenBrowser(url);
  opts.onReady?.({ id: decision.id, token: decision.token, url });
  console.error(`arqui: decision ${decision.id} opened`);
  await safeProgress(opts)(`Decision view opened in the browser. If it did not open, visit: ${url}`);
  const outcome = await waitWithProgress(decision, opts);
  return { outcome, decision };
}

/** continue_decision: deliver answers (+ optional revisions), then wait again. */
export async function continueDecision(
  input: ContinueDecision,
  opts: WaitOptions = {}
): Promise<{ ok: true; outcome: WaitResult; decision: PendingDecision; warnings: string[] } | { ok: false; error: string }> {
  const d = getById(input.decisionId);
  if (!d) return { ok: false, error: `Unknown or expired decisionId "${input.decisionId}". Start a new one with request_decision.` };

  // Lists default to empty: the MCP schema fills them in, direct callers (preview, tests) may not.
  const answers = input.answers ?? [];
  const deepDives = input.deepDives ?? [];
  const applied = applyAgentReply(d, answers, input.revise, deepDives, input.diveLayout);
  if (!applied.ok) return { ok: false, error: `${applied.error}. Nothing was applied; fix it and call continue_decision again.` };
  const { warnings } = applied;

  // The developer may have decided while the agent was researching.
  if (d.outcome) {
    maybeIdleShutdown();
    return { ok: true, outcome: d.outcome, decision: d, warnings };
  }

  // Every question and deep dive the agent received must be delivered before it waits again.
  const open = unansweredQuestions(d);
  const dives = pendingDives(d);
  if ((open.length || dives.length) && answers.length === 0 && deepDives.length === 0) {
    const missing = [...open.map((q) => `question ${q.threadId}`), ...dives.map((x) => `deep dive for "${x.optionId}"`)];
    return {
      ok: false,
      error: `Still open: ${missing.join(', ')}. Call continue_decision with one answer per threadId and one deepDives entry per requested option.`,
    };
  }
  if (open.length || dives.length)
    return { ok: true, outcome: { status: 'question', questions: open, dives, reminder: true }, decision: d, warnings };

  try {
    await safeProgress(opts)('Answer delivered to the decision view.');
    const outcome = await waitWithProgress(d, opts);
    return { ok: true, outcome, decision: d, warnings };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
