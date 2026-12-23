// The coding agents reasonBoard knows how to set up: where each keeps its settings, how reasonBoard is registered
// there, the rule that lets it use reasonBoard's tools without asking before every call, and how to take both out. `reasonboard
// allow` writes the rule where reasonBoard is registered already; `reasonboard setup` (setup.ts) registers it and offers the
// rule; `reasonboard uninstall` (uninstall.ts) removes both. The developer runs them: a
// server must not approve itself, so nothing here runs when reasonBoard serves a client.
// Edits keep the file's comments and everything else in it. A file that doesn't parse is left alone.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { applyEdits, createScanner, findNodeAtLocation, modify, parse, parseTree, SyntaxKind, type JSONPath, type ParseError } from 'jsonc-parser';

export const TOOLS = ['get_block_catalog', 'request_decision', 'continue_decision', 'wait_decision', 'close_decision'];

export interface Machine {
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  run?: Run;
}
export interface AllowOptions extends Machine {
  only?: string[]; // agent ids; naming one also skips the "is reasonBoard registered there?" check
  dryRun?: boolean;
  startCursorList?: boolean; // create Cursor's allowlist file (default: when cursor is named)
}
/** Run a command found on the PATH. */
export type Run = (bin: string, args: string[]) => { ok: boolean; out: string };
/** The command that starts the reasonBoard server, for the registration. */
export type Launch = { command: string; args: string[] };
export interface AllowResult {
  id: string;
  name: string;
  status: 'added' | 'already' | 'not-registered' | 'manual' | 'error';
  file?: string;
  detail?: string;
}

export interface Where {
  home: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  run: Run;
  startCursorList: boolean;
}
export function where(m: Machine, startCursorList = false): Where {
  const env = m.env ?? process.env;
  const platform = m.platform ?? process.platform;
  return { home: m.home ?? homedir(), env, platform, startCursorList, run: m.run ?? ((bin, args) => runCommand(bin, args, env, platform)) };
}

interface Agent {
  id: string;
  name: string;
  /** Is the agent on this machine? */
  installed: (w: Where) => boolean;
  /** Register reasonBoard for the user. Called only when it isn't registered; throws when it can't. */
  register: (w: Where, l: Launch) => void;
  /** Is reasonBoard registered for the user? Project-level registrations aren't searched. */
  registered: (w: Where) => boolean;
  /** The settings file the rule goes in. */
  file: (w: Where) => string;
  /** What the rule says there, for the developer to read before accepting it. */
  rule: string;
  /** The settings file it is registered in. */
  serverFile: (w: Where) => string;
  unregister: {
    present: (w: Where) => boolean; // throws when the file can't be read
    remove: (w: Where) => void;
    note?: (w: Where) => string | undefined; // what it can't remove
  };
  /** The rule file's text without reasonBoard's rules. Left out where the rule is part of the registration. */
  disallow?: (text: string) => string;
  /** The file's new text (the same text: the rule is already there), or why it takes a manual step. */
  edit: (text: string, w: Where) => string | { manual: string };
}

// ---------- commands ----------
function findCommand(bin: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter))
    for (const ext of exts) if (dir && existsSync(join(dir, bin + ext))) return join(dir, bin + ext);
  return undefined;
}
function runCommand(bin: string, args: string[], env: NodeJS.ProcessEnv, platform: NodeJS.Platform): { ok: boolean; out: string } {
  const full = findCommand(bin, env, platform);
  if (!full) return { ok: false, out: `${bin} is not on the PATH` };
  const opts = { env, encoding: 'utf8' as const, timeout: 30_000, windowsHide: true };
  let r;
  if (/\.(cmd|bat)$/i.test(full)) {
    // Batch files only run through cmd.exe: quote every part, and refuse what quotes don't protect.
    if ([full, ...args].some((a) => /["%!\r\n]/.test(a))) return { ok: false, out: `a path has a character cmd.exe can't take safely` };
    r = spawnSync([full, ...args].map((a) => `"${a}"`).join(' '), { ...opts, shell: true });
  } else r = spawnSync(full, args, opts);
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || (r.error?.message ?? '') };
}
const onPath = (w: Where, ...bins: string[]) => bins.some((b) => findCommand(b, w.env, w.platform));

// ---------- JSON with comments ----------
const PARSE = { allowTrailingComma: true, allowEmptyContent: true };
function parseJson(text: string): any {
  const errors: ParseError[] = [];
  const value = parse(text, errors, PARSE);
  if (errors.length || (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))))
    throw new Error('the file is not valid JSON, so it was left as it is');
  return value ?? {};
}
function set(text: string, path: JSONPath, value: unknown, isArrayInsertion = false): string {
  const formattingOptions = { insertSpaces: !/^\t/m.test(text), tabSize: /^ {4}\S/m.test(text) && !/^ {2}\S/m.test(text) ? 4 : 2, eol: text.includes('\r\n') ? '\r\n' : '\n' };
  return applyEdits(text, modify(text, path, value, { formattingOptions, isArrayInsertion }));
}
/**
 * Take out the property or list item at `path`, with its comma. Comments around it stay. (jsonc-parser's own removal
 * leaves invalid JSON behind for the last item of a list, and next to trailing commas.)
 */
export function remove(text: string, path: JSONPath): string {
  const value = findNodeAtLocation(parseTree(text, [], PARSE)!, path);
  if (!value) return text;
  const node = typeof path.at(-1) === 'number' ? value : value.parent!;
  const siblings = node.parent!.children!;
  const i = siblings.indexOf(node);
  const comma = (from: number) => {
    const scan = createScanner(text, true);
    scan.setPosition(from);
    return scan.scan() === SyntaxKind.CommaToken ? scan.getTokenOffset() : -1;
  };
  let start = node.offset;
  let end = start + node.length;
  const after = comma(end);
  if (after >= 0) end = after + 1;
  if (after >= 0 && i < siblings.length - 1) return text.slice(0, start) + text.slice(end).replace(/^\s+/, ''); // the next one takes its place
  // The last one: close the gap before it, unless that would pull what follows into a line comment.
  if (/^\s*?(?:\n|$)/.test(text.slice(end)) || !/\n\s*$/.test(text.slice(0, start))) start = text.slice(0, start).trimEnd().length;
  const prev = siblings[i - 1];
  const before = after < 0 && prev ? comma(prev.offset + prev.length) : -1;
  return (before < 0 ? text.slice(0, start) : text.slice(0, before) + text.slice(before + 1, start)) + text.slice(end);
}
const at = (o: any, path: JSONPath) => path.reduce<any>((v, k) => v?.[k], o);

/** Add values to the list at `path`, creating it if needed. */
function addToList(text: string, path: JSONPath, values: string[]): string {
  for (const v of values) {
    const list = at(parseJson(text), path);
    if (list !== undefined && !Array.isArray(list)) throw new Error(`"${path.join('.')}" is not a list, so the file was left as it is`);
    if (list?.includes(v)) continue;
    text = list ? set(text, [...path, list.length], v, true) : set(text || '{}\n', path, [v]);
  }
  return text;
}

/** Drop from the list at `path` the entries that only name reasonBoard, written by us or by hand. */
function removeFromList(text: string, path: JSONPath, own: (entry: string) => boolean): string {
  const list = at(parseJson(text), path);
  if (!Array.isArray(list)) return text;
  for (let i = list.length - 1; i >= 0; i--) if (typeof list[i] === 'string' && own(list[i])) text = remove(text, [...path, i]);
  return text;
}

export const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : '');
function has(file: string, path: JSONPath): boolean {
  try {
    return at(parseJson(read(file)), path) !== undefined;
  } catch {
    return false;
  }
}

export function write(file: string, text: string): void {
  if (!file.endsWith('.toml')) parseJson(text); // never write a file its agent couldn't read
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
/** Add reasonBoard's entry to the servers at `path` of a JSON settings file. */
function addServer(file: string, path: JSONPath, entry: unknown): void {
  const text = read(file);
  const servers = at(parseJson(text), path);
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers))) throw new Error(`"${path.join('.')}" is not an object, so the file was left as it is`);
  write(file, set(text || '{}\n', [...path, 'reasonboard'], entry));
}

export const mentionsReasonBoard = (file: string) => {
  try {
    return /reasonboard/i.test(read(file));
  } catch {
    return true; // it exists and can't be read: worth saying
  }
};
/** Unregister from a JSON settings file, wherever reasonBoard is among `paths`. */
const jsonServer = (file: (w: Where) => string, ...paths: JSONPath[]) => {
  const own = paths.map((p) => [...p, 'reasonboard']);
  return {
    serverFile: file,
    unregister: {
      present: (w: Where) => own.some((p) => at(parseJson(read(file(w))), p) !== undefined),
      remove: (w: Where) => {
        let text = read(file(w));
        for (const p of own) if (at(parseJson(text), p) !== undefined) text = remove(text, p);
        write(file(w), text);
      },
    },
  };
};

// ---------- the agents ----------
const antigravityMcp = (w: Where) => join(w.home, '.gemini', 'config', 'mcp_config.json');
const cursorMcp = (w: Where) => join(w.home, '.cursor', 'mcp.json');
function openCodeFile(w: Where): string {
  const dir = join(w.env.XDG_CONFIG_HOME || join(w.home, '.config'), 'opencode');
  const jsonc = join(dir, 'opencode.jsonc');
  return existsSync(jsonc) ? jsonc : join(dir, 'opencode.json');
}
const claudeDir = (w: Where) => w.env.CLAUDE_CONFIG_DIR || join(w.home, '.claude');
const claudeJson = (w: Where) => join(w.env.CLAUDE_CONFIG_DIR || w.home, '.claude.json');
const geminiFile = (w: Where) => join(w.home, '.gemini', 'settings.json');
const clineFile = (w: Where) => w.env.CLINE_MCP_SETTINGS_PATH || join(w.home, '.cline', 'data', 'settings', 'cline_mcp_settings.json');
const zedFile = (w: Where) =>
  w.platform === 'win32' ? join(w.env.APPDATA || join(w.home, 'AppData', 'Roaming'), 'Zed', 'settings.json') : join(w.home, '.config', 'zed', 'settings.json');
const codexFile = (w: Where) => join(w.env.CODEX_HOME || join(w.home, '.codex'), 'config.toml');
const CODEX_TABLE = /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*(?:reasonboard|"reasonboard"|'reasonboard')[ \t]*\][ \t]*(?:#.*)?$/m;
// Any table header, and the ones that are reasonBoard's: its table and the ones under it (env, tools...).
const TOML_HEADER = /^[ \t]*\[{1,2}[ \t]*[A-Za-z0-9_"'-][^\r\n]*\][ \t]*(?:#.*)?$/gm;
const CODEX_OWN = /^[ \t]*\[{1,2}[ \t]*mcp_servers[ \t]*\.[ \t]*(?:reasonboard|"reasonboard"|'reasonboard')[ \t]*[.\]]/;
/** config.toml without reasonBoard's tables. Comments above the next table stay with it. */
function removeCodexTables(text: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  for (;;) {
    const heads = [...text.matchAll(TOML_HEADER)];
    const i = heads.findIndex((h) => CODEX_OWN.test(h[0]));
    if (i < 0) return text;
    const start = heads[i]!.index;
    const section = text.slice(start, heads[i + 1]?.index);
    if (/"""|'''/.test(section)) throw new Error('its entry has text on several lines, which reasonBoard does not edit: run "codex mcp remove reasonboard" instead');
    const lines = section.split(/(?<=\n)/);
    while (/^\s*(?:#.*)?$/.test(lines.at(-1)!.trimEnd())) lines.pop();
    const before = text.slice(0, start).trimEnd();
    const after = text.slice(start + lines.join('').length).replace(/^(?:[ \t]*\r?\n)+/, '');
    text = !before ? after : after.trim() ? `${before}${eol}${eol}${after}` : `${before}${eol}`;
  }
}
const NOT_IN_FILE = 'reasonBoard is not registered in this file: register it first';

const AGENTS: Agent[] = [
  {
    id: 'antigravity',
    name: 'Antigravity CLI',
    installed: (w) => onPath(w, 'agy') || existsSync(join(w.home, '.gemini', 'antigravity-cli')),
    registered: (w) => has(antigravityMcp(w), ['mcpServers', 'reasonboard']),
    // eager: otherwise the model sees only the tool's name, not when to use it
    register: (w, l) => addServer(antigravityMcp(w), ['mcpServers'], { ...l, tools: { request_decision: { eager: true } } }),
    ...jsonServer(antigravityMcp, ['mcpServers']),
    file: (w) => join(w.home, '.gemini', 'antigravity-cli', 'settings.json'),
    rule: 'mcp(reasonboard/*) in permissions.allow',
    disallow: (t) => removeFromList(t, ['permissions', 'allow'], (e) => e.startsWith('mcp(reasonboard/')),
    edit: (t) => addToList(t, ['permissions', 'allow'], ['mcp(reasonboard/*)']),
  },
  {
    id: 'claude',
    name: 'Claude Code',
    installed: (w) => onPath(w, 'claude'),
    // Its own command: ~/.claude.json is rewritten all the time by running sessions, so editing it could lose data.
    register: (w, l) => {
      const r = w.run('claude', ['mcp', 'add', '--scope', 'user', 'reasonboard', '--', l.command, ...l.args]);
      if (!r.ok) throw new Error(`"claude mcp add" failed: ${r.out.slice(0, 300)}`);
    },
    registered: (w) => {
      try {
        const c = parseJson(read(claudeJson(w)));
        return !!c.mcpServers?.reasonboard || Object.values<any>(c.projects ?? {}).some((p) => p?.mcpServers?.reasonboard);
      } catch {
        return false;
      }
    },
    serverFile: claudeJson,
    unregister: {
      present: (w) => !!parseJson(read(claudeJson(w))).mcpServers?.reasonboard,
      remove: (w) => {
        const r = w.run('claude', ['mcp', 'remove', '--scope', 'user', 'reasonboard']);
        if (!r.ok) throw new Error(`"claude mcp remove --scope user reasonboard" failed: ${r.out.slice(0, 300)}`);
      },
      // The "local" scope belongs to a folder, and its command only works from inside it.
      note: (w) => {
        const projects = Object.entries<any>(parseJson(read(claudeJson(w))).projects ?? {}).filter(([, p]) => p?.mcpServers?.reasonboard).map(([dir]) => dir);
        return projects.length ? `run "claude mcp remove --scope local reasonboard" in ${projects.join(', ')}` : undefined;
      },
    },
    file: (w) => join(claudeDir(w), 'settings.json'),
    rule: 'mcp__reasonboard__* in permissions.allow',
    disallow: (t) => removeFromList(t, ['permissions', 'allow'], (e) => e === 'mcp__reasonboard' || e.startsWith('mcp__reasonboard__')),
    edit: (t) => addToList(t, ['permissions', 'allow'], ['mcp__reasonboard__*']),
  },
  {
    id: 'codex',
    name: 'Codex',
    installed: (w) => onPath(w, 'codex') || existsSync(codexFile(w)),
    register: (w, l) => {
      const file = codexFile(w);
      const text = read(file);
      if (/^[ \t]*(?:\[[ \t]*mcp_servers[ \t]*\]|mcp_servers[ \t]*[.=])/m.test(text)) throw new Error('it writes mcp_servers in a form reasonBoard does not edit: run "codex mcp add" instead');
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const table = ['[mcp_servers.reasonboard]', `command = ${JSON.stringify(l.command)}`, `args = [${l.args.map((a) => JSON.stringify(a)).join(', ')}]`, ...(l.command === 'node' ? [] : ['startup_timeout_sec = 60']), ''].join(eol); // npx may download first; Codex allows 10 s
      write(file, text.trim() ? `${text.replace(/\s*$/, '')}${eol}${eol}${table}` : table);
    },
    registered: (w) => CODEX_TABLE.test(read(codexFile(w))),
    serverFile: codexFile,
    unregister: {
      present: (w) => removeCodexTables(read(codexFile(w))) !== read(codexFile(w)),
      remove: (w) => write(codexFile(w), removeCodexTables(read(codexFile(w)))),
      note: (w) => (/^[ \t]*(?:mcp_servers[ \t]*\.[ \t]*)?["']?reasonboard["']?[ \t]*[.=]/m.test(read(codexFile(w))) ? `run "codex mcp remove reasonboard": ${codexFile(w)} registers it in a form reasonBoard does not edit` : undefined),
    },
    file: codexFile,
    rule: 'default_tools_approval_mode = "approve" in [mcp_servers.reasonboard]',
    // TOML: one line in reasonBoard's own table. No parser needed, and the rest of the file isn't touched.
    edit: (t) => {
      const head = CODEX_TABLE.exec(t);
      if (!head) return { manual: NOT_IN_FILE };
      const start = head.index + head[0].length;
      const next = /^[ \t]*\[/m.exec(t.slice(start));
      const end = next ? start + next.index : t.length;
      const body = t.slice(start, end);
      const key = /^([ \t]*default_tools_approval_mode[ \t]*=[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*')/m;
      if (key.test(body)) return t.slice(0, start) + body.replace(key, '$1"approve"') + t.slice(end);
      return `${t.slice(0, start)}${t.includes('\r\n') ? '\r\n' : '\n'}default_tools_approval_mode = "approve"${t.slice(start)}`;
    },
  },
  {
    id: 'cursor',
    name: 'Cursor',
    installed: (w) => onPath(w, 'cursor', 'cursor-agent') || existsSync(join(w.home, '.cursor')),
    registered: (w) => has(cursorMcp(w), ['mcpServers', 'reasonboard']),
    register: (w, l) => addServer(cursorMcp(w), ['mcpServers'], l),
    ...jsonServer(cursorMcp, ['mcpServers']),
    file: (w) => join(w.home, '.cursor', 'permissions.json'),
    rule: 'reasonboard:* in mcpAllowlist',
    // An empty list would still replace the one in Cursor's settings: when only reasonBoard was in it, the list goes too.
    disallow: (t) => {
      const after = removeFromList(t, ['mcpAllowlist'], (e) => e.startsWith('reasonboard:'));
      return after !== t && !parseJson(after).mcpAllowlist.length ? remove(after, ['mcpAllowlist']) : after;
    },
    // The list in this file REPLACES the one kept in Cursor's settings: starting it could undo approvals.
    edit: (t, w) =>
      w.startCursorList || parseJson(t).mcpAllowlist !== undefined
        ? addToList(t, ['mcpAllowlist'], ['reasonboard:*'])
        : { manual: 'add "reasonboard:*" to the MCP allowlist in its settings, or run "reasonboard allow cursor" to start a list in ~/.cursor/permissions.json, which replaces that one' },
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    installed: (w) => onPath(w, 'gemini'), // ~/.gemini alone may be Antigravity's
    register: (w, l) => addServer(geminiFile(w), ['mcpServers'], l),
    registered: (w) => has(geminiFile(w), ['mcpServers', 'reasonboard']),
    ...jsonServer(geminiFile, ['mcpServers']),
    file: geminiFile,
    rule: '"trust": true in mcpServers.reasonboard',
    edit: (t) => {
      const server = at(parseJson(t), ['mcpServers', 'reasonboard']);
      if (!server) return { manual: NOT_IN_FILE };
      return server.trust === true ? t : set(t, ['mcpServers', 'reasonboard', 'trust'], true);
    },
  },
  {
    id: 'cline',
    name: 'Cline CLI',
    installed: (w) => onPath(w, 'cline') || existsSync(clineFile(w)),
    register: (w, l) => addServer(clineFile(w), ['mcpServers'], l),
    registered: (w) => has(clineFile(w), ['mcpServers', 'reasonboard']),
    ...jsonServer(clineFile, ['mcpServers']),
    file: clineFile,
    rule: 'the names of its 5 tools in mcpServers.reasonboard.autoApprove',
    edit: (t) => (at(parseJson(t), ['mcpServers', 'reasonboard']) ? addToList(t, ['mcpServers', 'reasonboard', 'autoApprove'], TOOLS) : { manual: NOT_IN_FILE }),
  },
  {
    id: 'zed',
    name: 'Zed',
    installed: (w) => onPath(w, 'zed', 'zeditor') || existsSync(zedFile(w)),
    register: (w, l) => addServer(zedFile(w), ['context_servers'], { ...l, env: {} }),
    registered: (w) => has(zedFile(w), ['context_servers', 'reasonboard']),
    ...jsonServer(zedFile, ['context_servers']),
    file: zedFile,
    rule: '"allow" for each of its 5 tools in agent.tool_permissions.tools',
    disallow: (t) => {
      const path = ['agent', 'tool_permissions', 'tools'];
      for (const key of Object.keys(at(parseJson(t), path) ?? {})) if (key.startsWith('mcp:reasonboard:')) t = remove(t, [...path, key]);
      return t;
    },
    edit: (t) => {
      for (const tool of TOOLS) {
        const path = ['agent', 'tool_permissions', 'tools', `mcp:reasonboard:${tool}`, 'default'];
        if (at(parseJson(t), path) !== 'allow') t = set(t || '{}\n', path, 'allow');
      }
      return t;
    },
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    installed: (w) => onPath(w, 'opencode') || existsSync(openCodeFile(w)),
    registered: (w) => has(openCodeFile(w), ['mcp', 'reasonboard']) || has(openCodeFile(w), ['mcp', 'servers', 'reasonboard']),
    // Version 2 moved the servers from "mcp" to "mcp.servers".
    register: (w, l) => {
      const file = openCodeFile(w);
      const v2 = has(file, ['mcp', 'servers']) || Number(/(\d+)\.\d+\.\d+/.exec(w.run('opencode', ['--version']).out)?.[1] ?? 1) >= 2;
      const entry = { type: 'local', command: [l.command, ...l.args] };
      addServer(file, v2 ? ['mcp', 'servers'] : ['mcp'], v2 ? entry : { ...entry, enabled: true });
    },
    ...jsonServer(openCodeFile, ['mcp'], ['mcp', 'servers']),
    file: openCodeFile,
    rule: 'none: it allows tools by default',
    // It allows tools by default, so there is no rule to add.
    edit: (t) => {
      const c = parseJson(t);
      return c.permission === undefined && c.permissions === undefined ? t : { manual: 'it allows tools by default, but this file has permission rules of your own: check that they allow "reasonboard_*"' };
    },
  },
];
export { AGENTS };
export const AGENT_IDS = AGENTS.map((a) => a.id);

export function allow(o: AllowOptions = {}): AllowResult[] {
  const only = o.only ?? [];
  return AGENTS.filter((a) => !only.length || only.includes(a.id)).map((a): AllowResult => {
    const named = only.includes(a.id);
    const w = where(o, o.startCursorList ?? named);
    const file = a.file(w);
    const base = { id: a.id, name: a.name, file };
    if (!named && !a.registered(w)) return { ...base, status: 'not-registered' };
    try {
      const before = read(file);
      const after = a.edit(before, w);
      if (typeof after !== 'string') return { ...base, status: 'manual', detail: after.manual };
      if (after === before) return { ...base, status: 'already' };
      if (!o.dryRun) write(file, after);
      return { ...base, status: 'added' };
    } catch (e) {
      return { ...base, status: 'error', detail: e instanceof Error ? e.message : String(e) };
    }
  });
}

const HELP = `Usage: reasonboard allow [agent...] [--dry-run]

Lets your coding agents use reasonBoard's tools without asking each time, by adding a rule to their user settings.
Without names: every agent below that has reasonBoard registered. Agents: ${AGENT_IDS.join(', ')}`;

/** The command line. Returns the exit code. */
export function allowCommand(args: string[]): number {
  const only = args.filter((a) => !a.startsWith('-'));
  const unknown = [...only.filter((a) => !AGENT_IDS.includes(a)), ...args.filter((a) => a.startsWith('-') && !['--dry-run', '--help', '-h'].includes(a))];
  if (unknown.length || args.includes('--help') || args.includes('-h')) {
    console.log(unknown.length ? `Unknown: ${unknown.join(', ')}\n\n${HELP}` : HELP);
    return unknown.length ? 1 : 0;
  }
  const dryRun = args.includes('--dry-run');
  const results = allow({ only, dryRun });
  const label = { added: dryRun ? 'would be added' : 'allowed', already: 'already allowed', manual: 'needs you', error: 'not changed', 'not-registered': '' };
  for (const r of results) if (r.status !== 'not-registered') console.log(`${r.name}: ${label[r.status]}${r.detail ? `: ${r.detail}` : ''}\n  ${r.file}`);
  const skipped = results.filter((r) => r.status === 'not-registered').map((r) => r.name);
  if (skipped.length) console.log(`\nSkipped, reasonBoard is not registered there: ${skipped.join(', ')}`);
  if (results.some((r) => r.status === 'added') && !dryRun) console.log('\nStart a new session in each agent for it to apply.');
  return results.some((r) => r.status === 'error') ? 1 : 0;
}
