import { PANEL_PREFERRED_WIDTH, clampPreferredWidth } from './resource-panel-geometry.js';
import {
  MAX_RESOURCE_TABS, resourceKey, type PanelEntry, type PanelResourceKind, type ResourcePanelState,
} from './resource-panel-types.js';

/** Minimal storage port so tests and non-browser hosts never touch globals. */
export interface PanelStoragePort {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const VERSION = 1;
const KINDS: readonly PanelResourceKind[] = ['file', 'document', 'artifact', 'canvas', 'browser'];
const MAX_TEXT = 200;

/** Convenience state is scoped by account and personal conversation, separate from workspace tabs. */
export function panelStorageKey(accountId: string, conversationId: string): string {
  return `exec:task-resources:v${VERSION}:${accountId}:${conversationId}`;
}

const clip = (value: unknown): string | null => (
  typeof value === 'string' && value.length > 0 ? value.slice(0, MAX_TEXT) : null
);

/** References only: kind, native id and display title, plus optional worker provenance. No claims, URLs, handles or buffers. */
export function serializePanelState(state: ResourcePanelState): string {
  const entries = state.entries.filter((entry) => !entry.sessionOnly).slice(0, MAX_RESOURCE_TABS);
  return JSON.stringify({
    v: VERSION,
    open: state.open,
    activeKey: entries.some((entry) => entry.key === state.activeKey) ? state.activeKey : null,
    width: state.preferredWidth,
    entries: entries.map((entry) => ({
      workerId: entry.workerId, resourceId: entry.resourceId, kind: entry.kind, title: entry.title.slice(0, MAX_TEXT),
    })),
  });
}

/** Restored entries are unverified: native revalidates each before a viewer may open. */
export function parsePanelState(raw: string | null): ResourcePanelState | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (data.v !== VERSION || !Array.isArray(data.entries)) return null;
    const seen = new Set<string>();
    const entries: PanelEntry[] = [];
    for (const item of data.entries.slice(0, MAX_RESOURCE_TABS) as Record<string, unknown>[]) {
      const resourceId = clip(item?.resourceId);
      const title = clip(item?.title);
      const workerId = clip(item?.workerId);
      if (!resourceId || !title) continue;
      if (!KINDS.includes(item.kind as PanelResourceKind)) continue;
      const key = resourceKey({ kind: item.kind as PanelResourceKind, resourceId });
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ key, workerId, resourceId, kind: item.kind as PanelResourceKind, title, status: 'checking', claim: null, tab: null });
    }
    const activeKey = typeof data.activeKey === 'string' && seen.has(data.activeKey) ? data.activeKey : null;
    const width = typeof data.width === 'number' ? clampPreferredWidth(data.width) : PANEL_PREFERRED_WIDTH;
    // The sidebar overview is a complete view with no tabs, so a saved open sidebar stays open.
    return { open: data.open === true, activeKey, entries, preferredWidth: width, notice: null };
  } catch {
    return null;
  }
}

export function loadPanelState(storage: PanelStoragePort | null, accountId: string, conversationId: string): ResourcePanelState | null {
  try { return parsePanelState(storage?.getItem(panelStorageKey(accountId, conversationId)) ?? null); } catch { return null; }
}

/** Returns false when storage failed. That only degrades restoration. */
export function savePanelState(storage: PanelStoragePort | null, accountId: string, conversationId: string, state: ResourcePanelState): boolean {
  if (!storage) return false;
  try { storage.setItem(panelStorageKey(accountId, conversationId), serializePanelState(state)); return true; } catch { return false; }
}
