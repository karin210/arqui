import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

// Read-only access to the developer's project, for the deep-dive "How the code would look" view:
// the file tree (names only) and the CURRENT content of files a deep dive says it changes.
// The agent only sends the forecast ("after"); "today" always comes from disk, so it is real code.
//
// Safety: everything stays inside the project root (realpath-checked, so symlinks cannot escape),
// files that look like secrets are never read, binaries and very large files are refused.

// Claude Code starts the MCP server in the session's working directory: that is the project.
export const PROJECT_ROOT = path.resolve(process.env.ARQUI_PROJECT_ROOT || process.cwd());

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

let cached: { at: number; value: ProjectFiles } | undefined;
export interface ProjectFiles {
  files: string[]; // posix paths relative to the root
  source: 'git' | 'walk' | 'none';
  truncated: boolean;
}

/** All project files (names only): `git ls-files` when it's a repo, else a bounded directory walk. */
export async function listProjectFiles(): Promise<ProjectFiles> {
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  let value: ProjectFiles;
  try {
    const out = await new Promise<string>((resolve, reject) =>
      execFile('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: PROJECT_ROOT, maxBuffer: 32 * 1024 * 1024, timeout: 5000, windowsHide: true }, (err, stdout) =>
        err ? reject(err) : resolve(stdout)
      )
    );
    const files = out.split('\0').filter(Boolean);
    value = { files: files.slice(0, MAX_LIST), source: 'git', truncated: files.length > MAX_LIST };
  } catch {
    value = await walk();
  }
  cached = { at: Date.now(), value };
  return value;
}

async function walk(): Promise<ProjectFiles> {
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
  await visit(PROJECT_ROOT, '');
  return { files, source: files.length ? 'walk' : 'none', truncated };
}

// ---------- symbol definitions ("open ensureReady() in my editor") ----------

const CODE_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte|astro|py|go|rs|java|kt|kts|rb|php|cs|swift|scala|dart|ex|exs|c|h|cc|cpp|hpp)$/i;
const MAX_INDEX_FILES = 4000;
const MAX_INDEX_BYTES = 48 * 1024 * 1024;
let index: Promise<{ path: string; text: string }[]> | undefined;
let indexedAt = 0;
const symbolCache = new Map<string, { path: string; line: number } | null>();
export const isSymbolName = (s: string) => /^[A-Za-z_$][\w$]{0,80}$/.test(s);

async function sourceIndex() {
  if (index && Date.now() - indexedAt < 60_000) return index;
  indexedAt = Date.now();
  symbolCache.clear();
  index = (async () => {
    const { files } = await listProjectFiles();
    const out: { path: string; text: string }[] = [];
    let bytes = 0;
    // Real source first: a definition in a test, script or example only wins if there is no other.
    const secondary = (p: string) => (/(^|\/)(tests?|__tests__|spec|e2e|scripts|examples?|fixtures|mocks?)\/|\.(test|spec)\.\w+$/i.test(p) ? 1 : 0);
    const ordered = [...files].sort((a, b) => secondary(a) - secondary(b));
    for (const rel of ordered) {
      if (out.length >= MAX_INDEX_FILES || bytes >= MAX_INDEX_BYTES) break;
      if (!CODE_EXT.test(rel) || isSecretPath(rel) || /(^|\/)(node_modules|dist|build|vendor)\//.test(rel)) continue;
      const r = await readProjectFile(rel);
      if (!r.ok) continue;
      bytes += r.content.length;
      out.push({ path: rel, text: r.content });
    }
    return out;
  })();
  return index;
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
export async function resolveSymbols(names: string[]): Promise<Record<string, { path: string; line: number } | null>> {
  const files = await sourceIndex();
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
export async function readProjectFile(rel: string): Promise<ReadResult> {
  if (isSecretPath(rel)) return { ok: false, status: 403, error: 'looks like a secrets file: not shown' };
  const abs = path.resolve(PROJECT_ROOT, rel);
  if (!inside(abs, PROJECT_ROOT)) return { ok: false, status: 403, error: 'outside the project' };
  let real: string;
  let realRoot: string;
  try {
    [real, realRoot] = await Promise.all([realpath(abs), realpath(PROJECT_ROOT)]);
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
