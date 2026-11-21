import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import type { TerminalHandoff } from '../../terminal/public.js';

const STASH_PREFIX = 'exec.detached-tab.';
const KEY_RE = /^tab-[0-9a-f]{12}$/;

/** What a tab window needs to take over a tab: the tab itself and where its worktree lives. */
export interface DetachedTabStash {
  tab: WorkspaceTab;
  worktreePath: string | null;
  /** Terminals only: the running process and what was drawn, handed to whoever takes the tab next. */
  terminal?: TerminalHandoff;
}

/** Canvas and browser tabs already have their own native windows. */
export function isGenericDetachable(tab: WorkspaceTab): boolean {
  if (tab.detachedWindow || tab.kind === 'canvas' || tab.kind === 'browser') return false;
  if (tab.kind === 'chat') return tab.sessionId !== null && tab.sessionId !== undefined;
  return true;
}

export function newDetachKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `tab-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The small address payload; the tab itself travels through the same-origin stash, never the URL. */
export function encodeTabWindowPayload(key: string, title: string): string {
  return JSON.stringify({ view: 'tab', key, title: title.slice(0, 120) });
}

export function parseTabWindowPayload(raw: string | null): { key: string } | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { view?: unknown; key?: unknown };
    return value.view === 'tab' && typeof value.key === 'string' && KEY_RE.test(value.key) ? { key: value.key } : null;
  } catch {
    return null;
  }
}

export function writeStash(key: string, stash: DetachedTabStash): void {
  localStorage.setItem(STASH_PREFIX + key, JSON.stringify(stash));
}

function isValidTerminalHandoff(value: unknown): value is TerminalHandoff {
  if (typeof value !== 'object' || value === null) return false;
  const term = value as Record<string, unknown>;
  return typeof term.wireId === 'string' && term.wireId.length > 0
    && typeof term.screen === 'string'
    && (term.offset === null || (typeof term.offset === 'number' && Number.isFinite(term.offset)));
}

export function readStash(key: string): DetachedTabStash | null {
  try {
    const raw = localStorage.getItem(STASH_PREFIX + key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<DetachedTabStash>;
    const tab = value?.tab as Partial<WorkspaceTab> | null | undefined;
    if (!tab || typeof tab !== 'object' || typeof tab.id !== 'string' || !tab.id
      || typeof tab.kind !== 'string' || !tab.kind || typeof tab.title !== 'string') return null;
    if (value.worktreePath !== null && typeof value.worktreePath !== 'string') return null;
    if (value.terminal !== undefined && !isValidTerminalHandoff(value.terminal)) return null;
    return value as DetachedTabStash;
  } catch {
    return null;
  }
}

export function clearStash(key: string): void {
  localStorage.removeItem(STASH_PREFIX + key);
}

/** No tab window survives a restart, so any stash found at boot is stale. */
export function clearStaleStashes(): void {
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const name = localStorage.key(i);
    if (name?.startsWith(STASH_PREFIX)) localStorage.removeItem(name);
  }
}
