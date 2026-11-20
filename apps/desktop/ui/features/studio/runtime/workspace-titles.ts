import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { CanvasTabChange } from '../model/contracts.js';
import type { Entry } from './workspace-entries.js';

interface Ports {
  getTab: (id: string) => CanvasWorkspaceTab | undefined;
  getEntry: (tab: CanvasWorkspaceTab) => Entry | undefined;
  canRename: (tab: CanvasWorkspaceTab) => boolean;
  onTabChange: (change: CanvasTabChange) => void;
}

const RENAME_FAILED = 'This canvas could not be renamed. Try again.';

type PendingRename = { title: string; entry: Entry; saved: Promise<boolean> };
export type CanvasTitlePreview = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ReadonlyMap<string, { title: string }>;
};

export function createWorkspaceTitles({ getTab, getEntry, canRename, onTabChange }: Ports) {
  let pending = new Map<string, PendingRename>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const getConfirmedTab = (id: string) => {
    const tab = getTab(id);
    const entry = tab && getEntry(tab);
    return tab && entry ? { ...tab, title: entry.title } : tab;
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => pending,
    clear() {
      if (!pending.size) return;
      pending = new Map();
      notify();
    },
    getConfirmedTab,
    settle: (id: string) => pending.get(id)?.saved,
    confirm(tab: CanvasWorkspaceTab, session: Entry['session'], change: CanvasTabChange) {
      const current = getTab(tab.id);
      if (!current || current.projectId !== tab.projectId || current.threadId !== tab.threadId) return;
      const entry = getEntry(current);
      if (entry?.session !== session || !change.title || entry.title === change.title) return;
      entry.title = change.title;
      onTabChange(change);
    },
    async rename(id: string, value: string) {
      const title = value.trim();
      const tab = getTab(id);
      const entry = tab && getEntry(tab);
      if (!tab || !entry || !canRename(tab) || !title || title.length > 256) throw new Error(RENAME_FAILED);
      const existing = pending.get(id);
      if (existing?.entry === entry) {
        if (existing.title !== title || !(await existing.saved)) throw new Error(RENAME_FAILED);
        return;
      }
      if (title === entry.title) return;

      const stillOwned = () => {
        const current = getTab(id);
        return current && getEntry(current) === entry;
      };
      const saved = Promise.resolve().then(async () => {
        try {
          if (!stillOwned()) return false;
          return (await entry.session.edit({ kind: 'title', title })) && Boolean(stillOwned());
        } catch {
          return false;
        } finally {
          if (pending.get(id) === rename) {
            pending = new Map(pending);
            pending.delete(id);
            notify();
          }
        }
      });
      const rename: PendingRename = { title, entry, saved };
      pending = new Map(pending).set(id, rename);
      notify();
      if (!(await rename.saved) && stillOwned()) throw new Error(RENAME_FAILED);
    },
  };
}
