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
