// Which editor "open in editor" links target. Resolution order:
//   1. the choice made in the page's "Linked editor" picker (kept for this MCP process)
//   2. REASONBOARD_EDITOR (set it in the MCP registration to make a choice permanent)
//   3. detection from the environment (terminal inside VS Code, Cursor, Zed, JetBrains…)
//   4. VS Code
// The page builds the actual links (zed://file/…, vscode://file/…): see EDITORS in ui/shared.js.

import { sessionEnv } from './open.js';

export const EDITOR_IDS = ['zed', 'vscode', 'cursor', 'windsurf', 'vscodium', 'idea', 'webstorm', 'pycharm', 'phpstorm', 'goland', 'rider'] as const;
export type EditorId = (typeof EDITOR_IDS)[number];

export const isEditorId = (v: unknown): v is EditorId => typeof v === 'string' && (EDITOR_IDS as readonly string[]).includes(v);

let chosen: EditorId | undefined;

export function setEditor(id: EditorId): void {
  chosen = id;
}

export function currentEditor(): { id: EditorId; source: 'picker' | 'env' | 'detected' | 'default' } {
  if (chosen) return { id: chosen, source: 'picker' };
  const env = process.env.REASONBOARD_EDITOR?.trim().toLowerCase();
  if (isEditorId(env)) return { id: env, source: 'env' };
  const detected = detect();
  return detected ? { id: detected, source: 'detected' } : { id: 'vscode', source: 'default' };
}

function detect(): EditorId | undefined {
  const e = sessionEnv();
  if (e.ZED_TERM || e.TERM_PROGRAM === 'zed') return 'zed';
  if (e.TERMINAL_EMULATOR === 'JetBrains-JediTerm') return 'idea';
  if (e.TERM_PROGRAM === 'vscode') {
    // VS Code forks report TERM_PROGRAM=vscode too; their install paths give them away.
    const hints = `${e.VSCODE_GIT_ASKPASS_NODE ?? ''} ${e.VSCODE_IPC_HOOK_CLI ?? ''} ${e.GIT_ASKPASS ?? ''}`.toLowerCase();
    if (e.CURSOR_TRACE_ID || hints.includes('cursor')) return 'cursor';
    if (hints.includes('windsurf')) return 'windsurf';
    if (hints.includes('vscodium')) return 'vscodium';
    return 'vscode';
  }
  return undefined;
}
