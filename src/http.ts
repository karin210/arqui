import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { DecisionSubmission, DeveloperMessage, WithdrawMessage } from './schema.js';
import {
  addDeveloperMessage,
  getAuthorized,
  hasOpenDecisions,
  settle,
  snapshot,
  withdrawMessage,
  type PendingDecision,
} from './store.js';

// Local-only HTTP server, started lazily on the first decision and shut down again once no
// decision is open (after a grace period, so tabs can still show the final state).
// Security model: 127.0.0.1 only + Host check (anti DNS-rebinding) + secret token per
// decision + no CORS headers + Origin check on POST + strict CSP.

let port = 0;
let starting: Promise<{ server: Server; origin: string }> | undefined;
let idleTimer: NodeJS.Timeout | undefined;
const IDLE_SHUTDOWN_MS = Number(process.env.ARQUI_IDLE_SHUTDOWN_MS) || 30_000;

export function ensureServer(): Promise<{ server: Server; origin: string }> {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  return (starting ??= start());
}

/** Call after a decision settles: frees the port once nothing is open anymore. */
export function maybeIdleShutdown(): void {
  if (!starting || hasOpenDecisions()) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (hasOpenDecisions()) return;
    console.error('arqui http: no open decisions, shutting down');
    void stopServer();
  }, IDLE_SHUTDOWN_MS);
  idleTimer.unref();
}

export async function getOrigin(): Promise<string> {
  return (await ensureServer()).origin;
}

export async function stopServer(): Promise<void> {
  if (!starting) return;
  const { server } = await starting;
  starting = undefined;
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

async function start(): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('arqui http error:', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve); // port 0 = OS picks a free one
  });
  server.unref(); // never keep the process alive once stdio closes
  port = (server.address() as AddressInfo).port;
  console.error(`arqui http listening on http://127.0.0.1:${port}`);
  return { server, origin: `http://127.0.0.1:${port}` };
}

const MAX_BODY = 64 * 1024;
const ID = '([a-f0-9]{16})';
const PAGE_ROUTE = new RegExp(`^/d/${ID}$`);
const API_ROUTE = new RegExp(`^/api/decisions/${ID}$`);
const ACTION_ROUTE = new RegExp(`^/api/decisions/${ID}/(submit|cancel|stop|messages|withdraw)$`);

// The view lives in ui/ (package root, next to dist/). Only these exact names are served: no path
// handling at all. The files are loaded ONCE, when this module loads, so a running server always
// serves the UI that matches its own code (a newer app.js against an older server breaks the page).
// ARQUI_UI_LIVE=1 (set by `npm run preview`) re-reads them per request for UI development.
const UI_DIR = new URL('../ui/', import.meta.url);
const UI_LIVE = !!process.env.ARQUI_UI_LIVE;
const ASSETS: Record<string, string> = {
  'app.js': 'text/javascript; charset=utf-8',
  'styles.css': 'text/css; charset=utf-8',
};
const UI_FILES = ['index.html', ...Object.keys(ASSETS)];
const uiCache = new Map(UI_FILES.map((name) => [name, readFileSync(new URL(name, UI_DIR), 'utf8')]));
const uiFile = async (name: string) => (UI_LIVE ? readFile(new URL(name, UI_DIR), 'utf8') : uiCache.get(name)!);
const ASSET_ROUTE = /^\/assets\/(app\.js|styles\.css)$/;
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, 'text/plain', 'Forbidden');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, 'text/plain', 'Method Not Allowed');
  }
  const isGet = req.method === 'GET';
  const methodNotAllowed = (allow: string) => {
    res.setHeader('Allow', allow);
    send(res, 405, 'text/plain', 'Method Not Allowed');
  };

  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

  const page = PAGE_ROUTE.exec(url.pathname);
  if (page) {
    if (!isGet) return methodNotAllowed('GET');
    const d = getAuthorized(page[1]!, url.searchParams.get('t'));
    if (!d) return notFound(res);
    const html = await uiFile('index.html');
    return send(res, 200, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': PAGE_CSP });
  }

  const asset = ASSET_ROUTE.exec(url.pathname);
  if (asset) {
    if (!isGet) return methodNotAllowed('GET');
    const name = asset[1]!;
    return send(res, 200, ASSETS[name]!, await uiFile(name));
  }

  const api = API_ROUTE.exec(url.pathname);
  if (api) {
    if (!isGet) return methodNotAllowed('GET');
    const d = getAuthorized(api[1]!, tokenHeader(req));
    if (!d) return notFound(res);
    return sendJson(res, 200, snapshot(d));
  }

  const action = ACTION_ROUTE.exec(url.pathname);
  if (action) {
    if (isGet) return methodNotAllowed('POST');
    const d = getAuthorized(action[1]!, tokenHeader(req));
    if (!d) return notFound(res);
    return handleAction(req, res, d, action[2] as Action);
  }

  return notFound(res);
}

type Action = 'submit' | 'cancel' | 'stop' | 'messages' | 'withdraw';

async function handleAction(req: IncomingMessage, res: ServerResponse, d: PendingDecision, kind: Action) {
  // Browsers always send Origin on cross-origin POSTs; reject anything that is not us.
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`)
    return sendJson(res, 403, { error: 'bad origin' });
  if (!(req.headers['content-type'] ?? '').startsWith('application/json'))
    return sendJson(res, 415, { error: 'content-type must be application/json' });

  const body = await readJson(req);
  if (!body.ok) return sendJson(res, body.status, { error: body.status === 413 ? 'body too large' : 'invalid JSON' });

  if (d.outcome) return sendJson(res, 409, { error: 'decision already closed', status: d.outcome.status });

  if (kind === 'cancel' || kind === 'stop') {
    settle(d, { status: kind === 'stop' ? 'stopped' : 'cancelled' });
    maybeIdleShutdown();
    return sendJson(res, 200, { ok: true });
  }

  if (kind === 'messages') {
    const msg = DeveloperMessage.safeParse(body.value);
    if (!msg.success) return sendJson(res, 400, { error: msg.error.issues[0]?.message ?? 'invalid message' });
    const r = addDeveloperMessage(d, msg.data);
    if ('error' in r) return sendJson(res, r.status, { error: r.error });
    return sendJson(res, 200, { ok: true, threadId: r.threadId, messageId: r.messageId });
  }

  if (kind === 'withdraw') {
    const w = WithdrawMessage.safeParse(body.value);
    if (!w.success) return sendJson(res, 400, { error: 'invalid withdraw request' });
    const r = withdrawMessage(d, w.data);
    if ('error' in r) return sendJson(res, r.status, { error: r.error });
    return sendJson(res, 200, { ok: true, ...r });
  }

  const parsed = DecisionSubmission.safeParse(body.value);
  if (!parsed.success) return sendJson(res, 400, { error: 'invalid submission' });
  if (!d.request.options.some((o) => o.id === parsed.data.optionId))
    return sendJson(res, 400, { error: `unknown optionId "${parsed.data.optionId}"` });

  settle(d, { status: 'decided', optionId: parsed.data.optionId, rationale: parsed.data.rationale.trim(), decidedAt: Date.now() });
  maybeIdleShutdown();
  return sendJson(res, 200, { ok: true });
}

function readJson(req: IncomingMessage): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> {
  return new Promise((resolve) => {
    let size = 0;
    let finished = false;
    const chunks: Buffer[] = [];
    const finish = (r: { ok: true; value: unknown } | { ok: false; status: number }) => {
      if (finished) return;
      finished = true;
      resolve(r);
    };
    req.on('data', (c: Buffer) => {
      if (finished) return;
      size += c.length;
      if (size > MAX_BODY) {
        finish({ ok: false, status: 413 });
        req.resume(); // drain and discard the rest
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        finish({ ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      } catch {
        finish({ ok: false, status: 400 });
      }
    });
    req.on('error', () => finish({ ok: false, status: 400 }));
  });
}

const tokenHeader = (req: IncomingMessage) => String(req.headers['x-arqui-token'] ?? '');

// Same response for "unknown id" and "wrong token": no oracle for probing.
function notFound(res: ServerResponse): void {
  send(res, 404, 'text/plain', 'Not found');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, 'application/json', JSON.stringify(body), { 'Content-Security-Policy': "default-src 'none'" });
}

function send(res: ServerResponse, status: number, type: string, body: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...extra,
  });
  res.end(body);
}
