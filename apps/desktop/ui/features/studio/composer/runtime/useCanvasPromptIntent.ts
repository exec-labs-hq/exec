import { useContext } from 'react';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { CanvasPromptIntent } from '../../model/chrome.js';
import { StudioWorkspaceContext } from '../../runtime/workspace-context.js';
import type { CanvasComposerSnapshot } from '../model/composer-chip.js';
import { generatingNodeIds, resolveCanvasPromptIntent } from '../model/prompt-intent.js';

export interface CanvasPromptIntentPorts {
  /** Existing synchronous pin owner; reveals the tab and makes it the prompt target. */
  pinCanvas: (tabId: string) => void;
  requestFocus: () => void;
  postDraft: (request: { targetTabId: string; text: string }) => void;
  /** Explicit chips and placement for the tab; applied once that tab is the prompt target. */
  setExplicit: (tabId: string, nodeIds: readonly string[], placement: CanvasComposerSnapshot['placement']) => void;
}

export type CanvasPromptIntentResult = 'queued' | 'unavailable' | 'stale';

/**
 * Right-click and chrome prompt intents. The tab must have a live, ready session in the current owner
 * lifetime (otherwise `stale`) and the intent must resolve against its replica graph (otherwise
 * `unavailable`) before anything changes. Then, in order: pin, explicit chips and placement, draft request,
 * focus. It never submits, selects, deselects or edits the document.
 */
export function useCanvasPromptIntent(ports: CanvasPromptIntentPorts): (tab: CanvasWorkspaceTab, intent: CanvasPromptIntent) => CanvasPromptIntentResult {
  const owner = useContext(StudioWorkspaceContext);
  return (tab, intent) => {
    const session = owner?.getSnapshot().lifetimeKey ? owner.lookup(tab) : null;
    const view = session?.getSnapshot();
    const editor = view?.state === 'ready' ? view.editor : null;
    if (!session || !view || !editor) return 'stale';
    const resolved = resolveCanvasPromptIntent(intent, editor.graph, {
      selectedIds: editor.state.selectedIds,
      generating: generatingNodeIds(view.project?.generations),
    });
    if (!resolved.ok) return 'unavailable';
    ports.pinCanvas(tab.id);
    if (intent.kind !== 'selection' && intent.kind !== 'timeline_audio') ports.setExplicit(tab.id, resolved.nodeIds, resolved.placement);
    if (resolved.draft) ports.postDraft({ targetTabId: tab.id, text: resolved.draft });
    ports.requestFocus();
    return 'queued';
  };
}
