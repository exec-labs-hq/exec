import { useCallback, useEffect, useRef } from 'react';

import type { ArtifactWorkspaceTab, CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { artifactProjectRename, artifactProjectRestore } from '../../../platform/tauri/artifacts.js';
import { onBrowserWindowChange } from '../../../platform/tauri/browser.js';
import { registerTaskBrowserOwner, useTabDetachHost } from '../../workspace/public.js';
import { useArtifactDraftCommands } from '../../artifacts/public.js';
import { useCanvasPopoutHost, useStudioWorkspace } from '../../studio/public.js';
import type { PanelCloseGuard } from '../model/resource-panel-ports.js';
import type { PanelLifecycle } from '../model/resource-panel-lifecycle.js';
import { usePanelWorkspaceTabs } from './usePanelWorkspaceTabs.js';
import type { TaskResourcePanelController } from './useTaskResourcePanel.js';

/**
 * Binds the existing Canvas owner and Artifact draft lifecycle to panel-owned tabs. Must render inside the
 * panel's Studio scope. Close always runs the real Save / Keep as draft / Cancel flow; a failed or
 * cancelled close leaves the owning tab in place.
 */
export function useTaskResourceLifecycle(
  controller: TaskResourcePanelController,
  visible: boolean,
  otherClose?: PanelCloseGuard,
  onError?: (message: string) => void,
  onMutate?: () => void,
): { lifecycle: PanelLifecycle; closeGuard: PanelCloseGuard } {
  const owner = useStudioWorkspace();
  const panelTabs = usePanelWorkspaceTabs(controller);
  const latest = useRef({ controller, visible, otherClose, onError, onMutate });
  latest.current = { controller, visible, otherClose, onError, onMutate };
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    const unregister = registerTaskBrowserOwner((label) => (
      latest.current.controller.state.entries.some((e) => e.tab?.kind === 'browser' && e.tab.webviewLabel === label)
    ));
    void onBrowserWindowChange((label, detached, page) => {
      const entry = latest.current.controller.state.entries.find(
        (item) => item.tab?.kind === 'browser' && item.tab.webviewLabel === label,
      );
      if (!entry) return;
      latest.current.controller.patchTab(entry.key, (tab) => (
        tab.kind === 'browser' ? { ...tab, detached, ...(page ?? {}) } : tab
      ));
    }).then((off) => { if (active) stop = off; else off(); });
    return () => { active = false; stop?.(); unregister(); };
  }, []);

  const keyOf = (tabId: string) => latest.current.controller.state.entries.find((entry) => entry.tab?.id === tabId)?.key;
  const select = useCallback((tabId: string) => { const key = keyOf(tabId); if (key) latest.current.controller.select(key); }, []);
  const artifactPlace = useCallback((tab: ArtifactWorkspaceTab) => panelTabs.place(tab, 'artifact', tab.artifactId), [panelTabs]);
  const draftTabs = useRef(panelTabs);
  draftTabs.current = panelTabs;
  const drafts = useArtifactDraftCommands(draftTabs, artifactPlace);
  // The project's own popout handshake, over panel tabs. No route is passed, so it never navigates.
  const popout = useCanvasPopoutHost({
    setWorkspaceTabs: panelTabs.setWorkspaceTabs,
    workspaceTabsRef: panelTabs.workspaceTabsRef,
    onError: (message) => latest.current.onError?.(message),
  });
  const tabDetach = useTabDetachHost({
    setWorkspaceTabs: panelTabs.setWorkspaceTabs,
    workspaceTabsRef: panelTabs.workspaceTabsRef,
    tabs: panelTabs.workspaceTabsRef.current.tabs,
    worktreePath: null,
    onError: (message) => latest.current.onError?.(message),
  });
  const patch = (tabId: string, change: Partial<ArtifactWorkspaceTab>) => {
    const key = keyOf(tabId);
    if (key) latest.current.controller.patchTab(key, (tab) => ({ ...tab, ...change }) as WorkspaceTab);
  };
  const findArtifact = (tabId: string) => panelTabs.workspaceTabsRef.current.tabs.find(
    (tab): tab is ArtifactWorkspaceTab => tab.id === tabId && tab.kind === 'artifact');

  const closeCanvas = useCallback(async (tab: CanvasWorkspaceTab): Promise<boolean> => {
    // A view-only draft has nothing to save or discard: it closes cleanly and the draft is left alone.
    if (!tab.draft || tab.readOnly) return owner.closeTab(tab.id);
    const choice = await owner.askDraftClose(tab.id);
    if (choice === 'cancel' || !alive.current) return false;
    if (choice === 'save') {
      const saved = await owner.publishNamed(tab.id, { reopen: false });
      if (saved === 'needs-name') select(tab.id); // the title asks for the name; the tab stays
      if (saved === 'saved' && alive.current) latest.current.onMutate?.();
      return saved === 'saved';
    }
    const closed = choice === 'keep' ? await owner.keepDraft(tab.id) : await owner.discardDraft(tab.id);
    if (closed && alive.current) latest.current.onMutate?.();
    return closed;
  }, [owner, select]);

  const closeGuard = useCallback<PanelCloseGuard>(async (tab) => {
    if (tab.kind === 'canvas') return closeCanvas(tab);
    if (tab.kind === 'artifact') {
      if (tab.readOnly) return true;
      const wasDraft = tab.draft === true;
      const outcome = await drafts.closeArtifactDraft(tab.id);
      if (outcome === 'failed') throw new Error('This artifact could not be closed. Try again.');
      if (wasDraft && outcome === 'closed' && alive.current) latest.current.onMutate?.();
      return outcome === 'closed';
    }
    return latest.current.otherClose ? latest.current.otherClose(tab) : true;
  }, [closeCanvas, drafts]);

  const lifecycle: PanelLifecycle = {
    detach: { start: (tabId) => { void tabDetach.detachTab(tabId); }, returnTab: (key) => { void tabDetach.returnTab(key); } },
    artifact: {
      rename: async (tabId, title) => {
        const tab = findArtifact(tabId);
        if (!tab) return;
        const renamed = await artifactProjectRename({ thread_id: tab.threadId, slug: tab.slug, title, draft: tab.draft });
        if (alive.current) {
          patch(tabId, { title: renamed.title });
          latest.current.onMutate?.();
        }
      },
      saveDraft: async (tabId, title) => {
        const outcome = await drafts.saveArtifactDraft(tabId, title);
        if (outcome === 'saved' && alive.current) latest.current.onMutate?.();
        return outcome;
      },
      duplicate: async (tabId) => {
        await drafts.duplicateArtifactTab(tabId);
        if (alive.current) latest.current.onMutate?.();
      },
      selectVersion: (tabId, versionId) => patch(tabId, { versionId }),
      restoreVersion: async (tabId, versionId) => {
        const tab = findArtifact(tabId);
        if (!tab) return;
        await artifactProjectRestore({ thread_id: tab.threadId, slug: tab.slug, version_id: versionId, draft: tab.draft });
        if (alive.current) {
          patch(tabId, { versionId: null });
          latest.current.onMutate?.();
        }
      },
    },
    canvas: {
      activate: select,
      close: (tabId) => { const key = keyOf(tabId); if (key) void latest.current.controller.closeResource(key); },
      popOut: (tabId) => { void popout.popOutCanvasTab(tabId); },
      returnHere: (tabId) => { void popout.returnCanvasTab(tabId); },
      isFocused: (tabId) => latest.current.visible && latest.current.controller.state.activeKey === keyOf(tabId),
    },
  };
  return { lifecycle, closeGuard };
}
