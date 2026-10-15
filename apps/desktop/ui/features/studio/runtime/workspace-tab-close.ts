import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { Entry } from './workspace-entries.js';
import { reportCloseFailure } from './close-diagnostics.js';

/**
 * Projects whose native close succeeded but whose tab is still on screen. Without this the still-mounted
 * pane finds no session and shows a failed-to-open card for a canvas the person just closed.
 * A mark is inert once its tab is gone or detached (a popped-out tab stays in the strip with no pane).
 */
export function createClosingMarks(getTabs: () => readonly CanvasWorkspaceTab[]) {
  const marked = new Set<string>();
  return {
    add: (projectId: string) => { marked.add(projectId); },
    clear: (projectId?: string) => { if (projectId === undefined) marked.clear(); else marked.delete(projectId); },
    has(projectId: string): boolean {
      if (!marked.has(projectId)) return false;
      const tab = getTabs().find((item) => item.projectId === projectId);
      if (tab && !tab.detached) return true;
      marked.delete(projectId);
      return false;
    },
  };
}
export type ClosingMarks = ReturnType<typeof createClosingMarks>;

interface Ports {
  tab: CanvasWorkspaceTab | undefined;
  entries: Map<string, Entry>;
  closing: ClosingMarks;
  isRetired: () => boolean;
  notify: () => void;
}

/** Retire only the exact client whose close succeeded; uncertain clients keep their owner. */
export async function closeOwnedCanvasTab({ tab, entries, closing, isRetired, notify }: Ports, discard = false): Promise<boolean> {
  if (!tab || (discard && !tab.draft)) return false;
  const entry = entries.get(tab.projectId);
  if (!entry) return !isRetired();
  if (entry.state !== 'closed') {
    closing.add(tab.projectId);
    try {
      if (discard) {
        entry.state = 'cleanup';
        await entry.session.discard();
      } else await entry.session.close();
    } catch (error) {
      reportCloseFailure(discard ? 'session-discard' : 'session-close', error);
      if (!isRetired() && entries.get(tab.projectId) === entry) {
        closing.clear(tab.projectId);
        entry.failed = true;
        notify();
      }
      return false;
    }
  }
  if (isRetired() || entries.get(tab.projectId) !== entry) return false;
  closing.add(tab.projectId); // before the delete is published, so no render sees the entry gone without it
  entries.delete(tab.projectId);
  if (entry.state !== 'closed') entry.session.retire();
  notify();
  return true;
}
