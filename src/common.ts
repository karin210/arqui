import { readFileSync } from 'node:fs';
import * as z from 'zod/v4';

// Small building blocks shared by the request schema (schema.ts) and the deep-dive blocks (blocks.ts).

export const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,40}$/, 'must be a lowercase slug, e.g. "jotai" or "auth-service"');

export const Level = z.enum(['low', 'medium', 'high']);

/** How something differs from today. Omitted = unchanged. */
export const Change = z.enum(['unchanged', 'added', 'modified', 'removed']).default('unchanged');

/** Unique node ids, and every edge points at an existing node. */
export function checkGraph(t: { nodes: { id: string }[]; edges: { from: string; to: string }[] }, ctx: z.RefinementCtx, path: PropertyKey[] = []) {
  const ids = new Set<string>();
  t.nodes.forEach((n, i) => {
    if (ids.has(n.id)) ctx.addIssue({ code: 'custom', message: `duplicate node id "${n.id}"`, path: [...path, 'nodes', i, 'id'] });
    ids.add(n.id);
  });
  t.edges.forEach((e, i) => {
    for (const end of ['from', 'to'] as const) {
      if (!ids.has(e[end])) ctx.addIssue({ code: 'custom', message: `edge ${end} "${e[end]}" is not a node id`, path: [...path, 'edges', i, end] });
    }
  });
}

/** A path inside the project: relative, forward slashes, no "..". */
export const RelPath = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !/^([a-zA-Z]:|[\\/])/.test(p) && !p.includes('\\') && !p.split('/').includes('..') && !p.includes('\0'), {
    message: 'a path relative to the project root with forward slashes, e.g. "app/stores/cart.ts"',
  });

export const lineCount = (s: string) => (s === '' ? 0 : s.replace(/\n$/, '').split('\n').length);

/** zod issues as one line each: "path: message". */
export function formatIssues(issues: readonly z.core.$ZodIssue[], prefix = ''): string[] {
  return issues.map((i) => {
    const p = [prefix, ...i.path.map(String)].filter(Boolean).join('.');
    return p ? `${p}: ${i.message}` : i.message;
  });
}

/** This package's version. */
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version as string;
