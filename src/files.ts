import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

// Read-only access to the developer's project, for the deep-dive "How the code would look" view:
// the file tree (names only) and the CURRENT content of files a deep dive says it changes.
// The agent only sends the forecast ("after"); "today" always comes from disk, so it is real code.
//
// Safety: everything stays inside the project root (realpath-checked, so symlinks cannot escape),
// files that look like secrets are never read, binaries and very large files are refused.

// Each decision has its own project root, the one the agent researched: request_decision's projectRoot
// is required, so the agent and reasonBoard always look at the same folder. This default (the folder reasonBoard
// was started in) only serves direct callers such as the preview and the tests.
export const DEFAULT_ROOT = path.resolve(process.cwd());

/**
 * The project root for a decision: `input` (an absolute path to an existing folder) or the default.
 * A drive root or the home folder itself is refused: that is not a project, and it would expose
 * (the names of) everything under it.
 */
export async function resolveProjectRoot(input?: string): Promise<{ ok: true; root: string } | { ok: false; error: string }> {
  if (!input) return { ok: true, root: DEFAULT_ROOT };
  if (!path.isAbsolute(input)) return { ok: false, error: `"${input}" is not an absolute path` };
  const root = path.resolve(input);
  const same = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase()); // Windows and macOS ignore case
  if (path.parse(root).root === root || same(root) === same(path.resolve(homedir())))
    return { ok: false, error: `"${root}" is a drive root or the home folder, not a project folder` };
  try {
    if (!(await stat(root)).isDirectory()) return { ok: false, error: `"${root}" is not a folder` };
  } catch {
    return { ok: false, error: `"${root}" does not exist` };
  }
  return { ok: true, root };
}

const MAX_FILE_BYTES = 300_000;
const MAX_LIST = 5000;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.output', '.svelte-kit', '.turbo', '.cache', 'vendor', 'target', '__pycache__', '.venv', 'venv']);
const SECRET_FILES = [
  /(^|\/)\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|crt|cer)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|\/)\.(npmrc|yarnrc|pypirc|netrc|git-credentials|htpasswd)$/i,
  /(^|\/)(credentials|secrets?)(\.[\w-]+)?$/i,
];

export const isSecretPath = (rel: string) => SECRET_FILES.some((re) => re.test(rel));

const inside = (p: string, root: string) => {
  const r = path.relative(root, p);
  return r !== '' && !r.startsWith('..') && !path.isAbsolute(r);
};

const listed = new Map<string, { at: number; value: ProjectFiles }>(); // per root
export interface ProjectFiles {
  files: string[]; // posix paths relative to the root
  source: 'git' | 'walk' | 'none';
  truncated: boolean;
}

/** All project files (names only): `git ls-files` when it's a repo, else a bounded directory walk. */
export async function listProjectFiles(root: string): Promise<ProjectFiles> {
  const cached = listed.get(root);
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  let value: ProjectFiles;
  try {
    const out = await new Promise<string>((resolve, reject) =>
      execFile('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, maxBuffer: 32 * 1024 * 1024, timeout: 5000, windowsHide: true }, (err, stdout) =>
        err ? reject(err) : resolve(stdout)
      )
    );
    const files = out.split('\0').filter(Boolean);
    value = { files: files.slice(0, MAX_LIST), source: 'git', truncated: files.length > MAX_LIST };
  } catch {
    value = await walk(root);
  }
  listed.set(root, { at: Date.now(), value });
  return value;
}

async function walk(root: string): Promise<ProjectFiles> {
  const files: string[] = [];
  let truncated = false;
  const visit = async (dir: string, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= MAX_LIST) return void (truncated = true);
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await visit(path.join(dir, e.name), childRel);
      } else if (e.isFile()) files.push(childRel);
    }
  };
  await visit(root, '');
  return { files, source: files.length ? 'walk' : 'none', truncated };
}

// ---------- symbol definitions ("open ensureReady() in my editor") ----------

const CODE_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte|astro|py|go|rs|java|kt|kts|rb|php|cs|swift|scala|dart|ex|exs|c|h|cc|cpp|hpp)$/i;
const MAX_INDEX_FILES = 4000;
const MAX_INDEX_BYTES = 48 * 1024 * 1024;
type SourceIndex = { at: number; files: Promise<{ path: string; text: string }[]>; symbols: Map<string, { path: string; line: number } | null> };
const indexes = new Map<string, SourceIndex>(); // per root
export const isSymbolName = (s: string) => /^[A-Za-z_$][\w$]{0,80}$/.test(s);

function sourceIndex(root: string): SourceIndex {
  const known = indexes.get(root);
  if (known && Date.now() - known.at < 60_000) return known;
  const files = (async () => {
    const { files } = await listProjectFiles(root);
    const out: { path: string; text: string }[] = [];
    let bytes = 0;
    // Real source first: a definition in a test, script or example only wins if there is no other.
    const secondary = (p: string) => (/(^|\/)(tests?|__tests__|spec|e2e|scripts|examples?|fixtures|mocks?)\/|\.(test|spec)\.\w+$/i.test(p) ? 1 : 0);
    const ordered = [...files].sort((a, b) => secondary(a) - secondary(b));
    for (const rel of ordered) {
      if (out.length >= MAX_INDEX_FILES || bytes >= MAX_INDEX_BYTES) break;
      if (!CODE_EXT.test(rel) || isSecretPath(rel) || /(^|\/)(node_modules|dist|build|vendor)\//.test(rel)) continue;
      const r = await readProjectFile(root, rel);
      if (!r.ok) continue;
      bytes += r.content.length;
      out.push({ path: rel, text: r.content });
    }
    return out;
  })();
  const fresh: SourceIndex = { at: Date.now(), files, symbols: new Map() };
  indexes.set(root, fresh);
  return fresh;
}

// Where a name is DEFINED (not merely used), across common languages.
function definitionPattern(name: string): RegExp {
  const n = name.replace(/\$/g, '\\$');
  const lead = '^[\\t ]*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?';
  const forms = [
    `function\\*?\\s+${n}\\b`, // function foo
    `(?:const|let|var)\\s+${n}\\b\\s*[:=]`, // const foo =
    `(?:class|interface|enum|struct|trait|object)\\s+${n}\\b`, // class Foo
    `type\\s+${n}\\b\\s*[=<]`, // type Foo =
    `def\\s+${n}\\s*[(:]`, // def foo( (Python / Ruby)
    `(?:pub(?:\\([^)]*\\))?\\s+)?fn\\s+${n}\\b`, // fn foo (Rust)
    `func\\s+(?:\\([^)]*\\)\\s*)?${n}\\s*\\(`, // func foo( (Go)
    `(?:(?:public|private|protected|static|readonly|override|get|set)\\s+)*${n}\\s*\\([^)]*\\)\\s*(?::[^={;]+)?\\{`, // method foo() {
  ];
  return new RegExp(`${lead}(?:${forms.join('|')})`, 'm');
}

/** First definition of each name in the project (null when not found). */
export async function resolveSymbols(root: string, names: string[]): Promise<Record<string, { path: string; line: number } | null>> {
  const { files: filesP, symbols: symbolCache } = sourceIndex(root);
  const files = await filesP;
  const result: Record<string, { path: string; line: number } | null> = {};
  for (const name of names) {
    if (!isSymbolName(name)) continue;
    if (!symbolCache.has(name)) {
      const re = definitionPattern(name);
      let found: { path: string; line: number } | null = null;
      for (const f of files) {
        const m = re.exec(f.text);
        if (m) {
          found = { path: f.path, line: f.text.slice(0, m.index).split('\n').length };
          break;
        }
      }
      symbolCache.set(name, found);
    }
    result[name] = symbolCache.get(name)!;
  }
  return result;
}

export type ReadResult = { ok: true; content: string } | { ok: false; status: number; error: string };

/** Current content of one project file (relative path), with all the safety checks. */
export async function readProjectFile(root: string, rel: string): Promise<ReadResult> {
  if (isSecretPath(rel)) return { ok: false, status: 403, error: 'looks like a secrets file: not shown' };
  const abs = path.resolve(root, rel);
  if (!inside(abs, root)) return { ok: false, status: 403, error: 'outside the project' };
  let real: string;
  let realRoot: string;
  try {
    [real, realRoot] = await Promise.all([realpath(abs), realpath(root)]);
  } catch {
    return { ok: false, status: 404, error: 'not found on disk' };
  }
  if (!inside(real, realRoot)) return { ok: false, status: 403, error: 'outside the project' };
  const st = await stat(real);
  if (!st.isFile()) return { ok: false, status: 404, error: 'not a file' };
  if (st.size > MAX_FILE_BYTES) return { ok: false, status: 413, error: 'too large to show' };
  const buf = await readFile(real);
  if (buf.includes(0)) return { ok: false, status: 415, error: 'binary file' };
  return { ok: true, content: buf.toString('utf8') };
}
