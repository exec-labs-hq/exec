import { useEffect, useRef, useState } from 'react';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { loadIconManifest, type IconManifest } from '../files/model/material-icons.js';
import type { WorkspaceTabMenuTarget } from './context-menu/model.js';
import type { WorkspaceTabCreateMenuTarget } from './create-menu/model.js';

interface UseWorkspaceTabStripStateOptions {
  tabs: WorkspaceTab[];
  activeId: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onRename: (id: string, title: string) => void;
}

/** Owns roving focus, inline rename, icon manifest hydration, and menu anchor state for WorkspaceTabStrip. */
export function useWorkspaceTabStripState({
  tabs,
  activeId,
  onActivate,
  onClose,
  onRename,
}: UseWorkspaceTabStripStateOptions) {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const tabContainerRefs = useRef(new Map<string, HTMLDivElement>());
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const focusAfterMutation = useRef(false);
  const [contextMenu, setContextMenu] = useState<WorkspaceTabMenuTarget | null>(null);
  const [createMenu, setCreateMenu] = useState<WorkspaceTabCreateMenuTarget | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [iconManifest, setIconManifest] = useState<IconManifest | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadIconManifest().then((manifest) => {
      if (!cancelled) setIconManifest(manifest);
    });
    return () => { cancelled = true; };
  }, []);

  // Closing a focused tab or creating from the plus must not drop keyboard
  // focus into the document body after React replaces the strip item.
  useEffect(() => {
    if (!focusAfterMutation.current) return;
    focusAfterMutation.current = false;
    tabRefs.current.get(activeId)?.focus();
  }, [activeId, tabs]);

  const scheduleTabFocus = (tabId: string): void => {
    const button = tabRefs.current.get(tabId);
    const view = button?.ownerDocument.defaultView ?? window;
    view.requestAnimationFrame(() => tabRefs.current.get(tabId)?.focus());
  };

  const onTabKeyDown = (event: React.KeyboardEvent, index: number): void => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    const tab = tabs[next];
    if (!tab) return;
    onActivate(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  };

  const beginRename = (id: string): void => {
    const tab = tabs.find((item) => item.id === id);
    if (!tab) return;
    setEditingTitle(tab.title);
    setEditingTabId(id);
  };
  const cancelRename = (): void => {
    const tabId = editingTabId;
    setEditingTabId(null);
    if (tabId) scheduleTabFocus(tabId);
  };
  const finishRename = (): void => {
    if (!editingTabId) return;
    const tabId = editingTabId;
    const title = editingTitle.trim();
    if (title) onRename(tabId, title);
    setEditingTabId(null);
    scheduleTabFocus(tabId);
  };

  return {
    tabRefs,
    tabContainerRefs,
    createButtonRef,
    contextMenu,
    setContextMenu,
    createMenu,
    setCreateMenu,
    editingTabId,
    editingTitle,
    setEditingTitle,
    editingTab: editingTabId ? tabs.find((tab) => tab.id === editingTabId) ?? null : null,
    iconManifest,
    onTabKeyDown,
    beginRename,
    cancelRename,
    finishRename,
    createWorkspaceTab: (action: () => void): void => {
      focusAfterMutation.current = true;
      action();
    },
    closeWorkspaceTab: (id: string): void => {
      focusAfterMutation.current = true;
      onClose(id);
    },
    openContextMenu: (tab: WorkspaceTab, event: React.MouseEvent): void => {
      event.preventDefault();
      onActivate(tab.id);
      setContextMenu({ id: tab.id, x: event.clientX, y: event.clientY });
    },
    toggleCreateMenu: (target: WorkspaceTabCreateMenuTarget): void => {
      setCreateMenu((current) => (current ? null : target));
    },
  };
}
