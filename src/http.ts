import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { DecisionSubmission, DeveloperMessage, DiveRequest, QuestionSuggestionRequest, WithdrawMessage } from './schema.js';
import { isSymbolName, listProjectFiles, readProjectFile, resolveSymbols } from './files.js';
import { currentEditor, isEditorId, setEditor } from './editor.js';
import {
  bumpAll,
  addDeveloperMessage,
  addDiveRequest,
  addSuggestionRequest,
  diveFilePaths,
  getAuthorized,
  hasOpenDecisions,
  reportPresence,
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
const IDLE_SHUTDOWN_MS = Number(process.env.REASONBOARD_IDLE_SHUTDOWN_MS) || 30_000;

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
    console.error('reasonboard http: no open decisions, shutting down');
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
      console.error('reasonboard http error:', err);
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
  console.error(`reasonboard http listening on http://127.0.0.1:${port}`);
  return { server, origin: `http://127.0.0.1:${port}` };
}

const MAX_BODY = 64 * 1024;
const ID = '([a-f0-9]{16})';
const PAGE_ROUTE = new RegExp(`^/d/${ID}$`);
const DIVE_ROUTE = new RegExp(`^/d/${ID}/options/([a-z0-9][a-z0-9-]{0,40})$`);
const API_ROUTE = new RegExp(`^/api/decisions/${ID}$`);
const TREE_ROUTE = new RegExp(`^/api/decisions/${ID}/tree$`);
const FILE_ROUTE = new RegExp(`^/api/decisions/${ID}/file$`);
const ACTION_ROUTE = new RegExp(`^/api/decisions/${ID}/(submit|stop|messages|withdraw|dives|question-suggestions|editor|resolve)$`);
const PRESENCE = /^([A-Za-z0-9_-]{8,40}):([01])$/;

// The view lives in ui/ (package root, next to dist/). Only these exact names are served: no path
// handling at all. The files are loaded ONCE, when this module loads, so a running server always
// serves the UI that matches its own code (a newer app.js against an older server breaks the page).
// REASONBOARD_UI_LIVE=1 (set by `npm run preview`) re-reads them per request for UI development.
const UI_DIR = new URL('../ui/', import.meta.url);
const UI_LIVE = !!process.env.REASONBOARD_UI_LIVE;
const ASSETS: Record<string, string> = {
  'app.js': 'text/javascript; charset=utf-8',
  'blocks.js': 'text/javascript; charset=utf-8',
  'decision-bar.js': 'text/javascript; charset=utf-8',
  'dive.js': 'text/javascript; charset=utf-8',
  'export.js': 'text/javascript; charset=utf-8',
  'i18n.js': 'text/javascript; charset=utf-8',
  'panel.js': 'text/javascript; charset=utf-8',
  'picker.js': 'text/javascript; charset=utf-8',
  'shared.js': 'text/javascript; charset=utf-8',
  'zoom.js': 'text/javascript; charset=utf-8',
  'styles.css': 'text/css; charset=utf-8',
  'logo.svg': 'image/svg+xml',
  ...Object.fromEntries(['inter', 'jetbrains-mono'].flatMap((f) => ['latin', 'latin-ext'].map((set) => [`fonts/${f}-${set}-wght-normal.woff2`, 'font/woff2']))),
};
// The page's own text, one catalog per language: adding a language is adding its file.
const LOCALES = readdirSync(new URL('locales/', UI_DIR)).flatMap((f) => (f.endsWith('.json') ? [f.slice(0, -5)] : []));
for (const code of LOCALES) ASSETS[`locales/${code}.json`] = 'application/json; charset=utf-8';
const UI_FILES = ['index.html', 'dive.html', ...Object.keys(ASSETS)];
const uiCache = new Map(UI_FILES.map((name) => [name, readFileSync(new URL(name, UI_DIR))]));
const uiFile = async (name: string) => (UI_LIVE ? readFile(new URL(name, UI_DIR)) : uiCache.get(name)!);

/** The catalog for a language: its own ("pt-BR"), a more general one ("pt"), or English. */
export function uiLocale(language: string): string {
  for (let code = language; code; code = code.slice(0, Math.max(0, code.lastIndexOf('-')))) if (LOCALES.includes(code)) return code;
  return 'en';
}
// A page says its language in <html>: what the agent wrote in, and the catalog for the page's own text (ui/i18n.js).
// `language` goes into the HTML: the schema only lets a language code through (letters, digits and hyphens).
async function pageHtml(name: string, language = 'en') {
  return (await uiFile(name)).toString('utf8').replace('<html lang="en">', `<html lang="${language}" data-ui-lang="${uiLocale(language)}">`);
}
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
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
    const html = await pageHtml('index.html', d.request.language);
    return send(res, 200, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': PAGE_CSP });
  }

  const dive = DIVE_ROUTE.exec(url.pathname);
  if (dive) {
    if (!isGet) return methodNotAllowed('GET');
    const d = getAuthorized(dive[1]!, url.searchParams.get('t'));
    if (!d || !d.request.options.some((o) => o.id === dive[2])) return notFound(res);
    const html = await pageHtml('dive.html', d.request.language);
    return send(res, 200, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': PAGE_CSP });
  }

  const name = url.pathname.startsWith('/assets/') ? url.pathname.slice('/assets/'.length) : '';
  if (Object.hasOwn(ASSETS, name)) {
    if (!isGet) return methodNotAllowed('GET');
    return send(res, 200, ASSETS[name]!, await uiFile(name));
  }

  const api = API_ROUTE.exec(url.pathname);
  if (api) {
    if (!isGet) return methodNotAllowed('GET');
    const d = getAuthorized(api[1]!, tokenHeader(req));
    if (!d) return notFound(res);
    // Every request of a page says whether it has the developer's focus: "<tab id>:<1|0>".
    const presence = PRESENCE.exec(String(req.headers['x-reasonboard-presence'] ?? ''));
    if (presence) reportPresence(d, presence[1]!, presence[2] === '1');
    if (url.searchParams.has('ping')) return sendJson(res, 200, { ok: true }); // a closing tab's last report
    // Pages poll every 2 s: if they already have this version, skip the (possibly large) snapshot.
    if (url.searchParams.get('v') === String(d.version)) return sendJson(res, 200, { unchanged: true, version: d.version });
    return sendJson(res, 200, { ...snapshot(d), workspace: workspace(d) });
  }

  // Deep dive "How the code would look": the project tree (names only) ...
  const tree = TREE_ROUTE.exec(url.pathname);
  if (tree) {
    if (!isGet) return methodNotAllowed('GET');
    const d = getAuthorized(tree[1]!, tokenHeader(req));
    if (!d) return notFound(res);
    return sendJson(res, 200, await listProjectFiles(d.projectRoot));
  }

  // ... and the current content of a file, ONLY if a ready deep dive of this decision lists it.
  const file = FILE_ROUTE.exec(url.pathname);
  if (file) {
    if (!isGet) return methodNotAllowed('GET');
    const d = getAuthorized(file[1]!, tokenHeader(req));
    if (!d) return notFound(res);
    const rel = url.searchParams.get('path') ?? '';
    if (!diveFilePaths(d).has(rel)) return sendJson(res, 404, { error: 'not part of a deep dive' });
    const r = await readProjectFile(d.projectRoot, rel);
    return r.ok ? sendJson(res, 200, { path: rel, content: r.content }) : sendJson(res, r.status, { error: r.error });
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

type Action = 'submit' | 'stop' | 'messages' | 'withdraw' | 'dives' | 'question-suggestions' | 'editor' | 'resolve';

// What the page needs to build "open in editor" links: the decision's own project.
const workspace = (d: PendingDecision) => ({ root: d.projectRoot.replace(/\\/g, '/'), editor: currentEditor().id });

async function handleAction(req: IncomingMessage, res: ServerResponse, d: PendingDecision, kind: Action) {
  // Browsers always send Origin on cross-origin POSTs; reject anything that is not us.
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`)
    return sendJson(res, 403, { error: 'bad origin' });
  if (!(req.headers['content-type'] ?? '').startsWith('application/json'))
    return sendJson(res, 415, { error: 'content-type must be application/json' });

  const body = await readJson(req);
  if (!body.ok) return sendJson(res, body.status, { error: body.status === 413 ? 'body too large' : 'invalid JSON' });

  // Editor links keep working after the decision closes (the page stays readable).
  if (kind === 'editor') {
    const editor = (body.value as { editor?: unknown } | null)?.editor;
    if (!isEditorId(editor)) return sendJson(res, 400, { error: 'unknown editor' });
    setEditor(editor);
    bumpAll(); // every open tab re-fetches and updates its links
    return sendJson(res, 200, { ok: true, editor });
  }
  if (kind === 'resolve') {
    const names = (body.value as { symbols?: unknown } | null)?.symbols;
    if (!Array.isArray(names) || names.length > 60) return sendJson(res, 400, { error: 'symbols must be an array of up to 60 names' });
    return sendJson(res, 200, { symbols: await resolveSymbols(d.projectRoot, names.filter((n): n is string => typeof n === 'string' && isSymbolName(n))) });
  }

  if (d.outcome) return sendJson(res, 409, { error: 'decision already closed', status: d.outcome.status });

  // Is the agent waiting for this click? If not (it is away or working), the page tells the developer
  // to say "continue" in their chat, or the agent only learns of it when they next write there.
  const agentListening = !!d.waiter;

  if (kind === 'stop') {
    settle(d, { status: 'stopped' });
    maybeIdleShutdown();
    return sendJson(res, 200, { ok: true, agentListening });
  }

  if (kind === 'messages') {
    const msg = DeveloperMessage.safeParse(body.value);
    if (!msg.success) return sendJson(res, 400, { error: msg.error.issues[0]?.message ?? 'invalid message' });
    const r = addDeveloperMessage(d, msg.data);
    if ('error' in r) return sendJson(res, r.status, { error: r.error });
    return sendJson(res, 200, { ok: true, threadId: r.threadId, messageId: r.messageId });
  }

  if (kind === 'dives') {
    const r0 = DiveRequest.safeParse(body.value);
    if (!r0.success) return sendJson(res, 400, { error: 'invalid deep-dive request' });
    const r = addDiveRequest(d, r0.data.optionId);
    if ('error' in r) return sendJson(res, r.status, { error: r.error });
    return sendJson(res, 200, { ok: true, ...r });
  }

  // The context picker: the developer pointed at something; the agent suggests questions about it.
  if (kind === 'question-suggestions') {
    const q = QuestionSuggestionRequest.safeParse(body.value);
    if (!q.success) return sendJson(res, 400, { error: 'invalid suggestion request' });
    const r = addSuggestionRequest(d, q.data.context);
    if ('error' in r) return sendJson(res, r.status, { error: r.error });
    return sendJson(res, 200, { ok: true, requestId: r.requestId, agentListening });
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

  settle(d, { status: 'decided', optionId: parsed.data.optionId, rationale: parsed.data.rationale || undefined, record: parsed.data.record === false ? false : undefined, decidedAt: Date.now(), via: 'view' });
  maybeIdleShutdown();
  return sendJson(res, 200, { ok: true, agentListening });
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

const tokenHeader = (req: IncomingMessage) => String(req.headers['x-reasonboard-token'] ?? '');

// Same response for "unknown id" and "wrong token": no oracle for probing.
function notFound(res: ServerResponse): void {
  send(res, 404, 'text/plain', 'Not found');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, 'application/json', JSON.stringify(body), { 'Content-Security-Policy': "default-src 'none'" });
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}): void {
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
