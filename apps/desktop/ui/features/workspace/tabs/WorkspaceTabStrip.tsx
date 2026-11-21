import { useEffect, useRef, useState } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { loadIconManifest, type IconManifest } from '../files/model/material-icons.js';
import type { WorkspaceTabMenuTarget } from './context-menu/model.js';
import type { WorkspaceTabCreateMenuTarget } from './create-menu/model.js';
import { stripVisibleTabs } from './model/delegated-tabs.js';
import { WorkspaceTabStripFrame } from './WorkspaceTabItem.js';
import { WorkspaceTabStripList } from './WorkspaceTabStripList.js';
import { WorkspaceTabStripMenus } from './WorkspaceTabStripMenus.js';
import { WorkspaceTabTitleEditor } from './WorkspaceTabTitleEditor.js';

export interface WorkspaceTabStripProps {
  tabs: WorkspaceTab[];
  activeId: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNewTerminal: () => void;
  onNewMarkdown: () => void;
  onNewBrowser: () => void;
  onNewCanvas: () => void;
  onNewArtifact?: () => void;
  onNewHarnessChat: (harnessId: string, modelId: string | null) => void;
  onNewTerminalAgent: (agentId: string, agentName: string, icon: string) => void;
  onManageAgents: () => void;
  /** False outside a repository thread, where native refuses to open a PTY. */
  canUseTerminals?: boolean;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string) => void;
  onSplit: (id: string, side: 'left' | 'right') => void;
  /** Opens the tab in its own window; undefined when the tab kind cannot detach. */
  getDetach?: (tab: WorkspaceTab) => (() => void) | undefined;
  /** The document an agent is currently writing, if any. */
  agentOwnedTabId?: string | null;
  /** Tabs whose agent is working, rendered as a living underline. */
  workingTabIds?: ReadonlySet<string>;
  /** A split pane has its own strip but cannot create an unrelated tab there. */
  allowNewChat?: boolean;
  /**
   * Optional per-tab chrome the strip itself knows nothing about, such as the
   * delegated-worker badge a parent chat carries. Returning null is normal.
   */
  renderTabAccessory?: (tab: WorkspaceTab, active: boolean) => React.ReactNode;
  /**
   * Optional chrome pinned to the trailing edge of the strip, just before the
   * create control, such as the live worker-activity chip. Returning null is
   * normal and keeps the row clean.
   */
  renderTrailingAccessory?: () => React.ReactNode;
}

/** A shared empty set, so the default prop is referentially stable per render. */
const EMPTY_WORKING_TAB_IDS: ReadonlySet<string> = new Set();

/** Accessible workspace strip with roving focus, title editing, and anchored menus. */
export function WorkspaceTabStrip({
  tabs: allTabs,
  activeId,
  onActivate,
  onClose,
  onNewTerminal,
  onNewMarkdown,
  onNewBrowser,
  onNewCanvas,
  onNewArtifact,
  onNewHarnessChat,
  onNewTerminalAgent,
  onManageAgents,
  canUseTerminals = true,
  onRename,
  onTogglePin,
  onSplit,
  getDetach,
  agentOwnedTabId = null,
  workingTabIds = EMPTY_WORKING_TAB_IDS,
  allowNewChat = true,
  renderTabAccessory,
  renderTrailingAccessory,
}: WorkspaceTabStripProps): React.JSX.Element {
  // All workspace tabs are visible in the single view panel so they can be
  // seen, switched to, and closed directly without hidden background tabs.
  const tabs = stripVisibleTabs(allTabs, activeId);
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

  const moveFocus = (index: number): void => {
    const tab = tabs[index];
    if (!tab) return;
    onActivate(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  };

  const onTabKeyDown = (event: React.KeyboardEvent, index: number): void => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    moveFocus(next);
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
    if (tabId) window.requestAnimationFrame(() => tabRefs.current.get(tabId)?.focus());
  };
  const finishRename = (): void => {
    if (!editingTabId) return;
    const tabId = editingTabId;
    const title = editingTitle.trim();
    if (title) onRename(tabId, title);
    setEditingTabId(null);
    window.requestAnimationFrame(() => tabRefs.current.get(tabId)?.focus());
  };
  const createWorkspaceTab = (action: () => void): void => {
    focusAfterMutation.current = true;
    action();
  };
  const closeWorkspaceTab = (id: string): void => {
    focusAfterMutation.current = true;
    onClose(id);
  };
  const openContextMenu = (tab: WorkspaceTab, event: React.MouseEvent): void => {
    event.preventDefault();
    onActivate(tab.id);
    setContextMenu({ id: tab.id, x: event.clientX, y: event.clientY });
  };
  const toggleCreateMenu = (target: WorkspaceTabCreateMenuTarget): void => {
    setCreateMenu((current) => current ? null : target);
  };
  const editingTab = editingTabId ? tabs.find((tab) => tab.id === editingTabId) ?? null : null;
  // An empty strip is not a container of anything: it drops its hairline and
  // its surface so the canvas below reads as one uninterrupted space, and the
  // create control becomes the single deliberate object in the row.
  const empty = tabs.length === 0;

  return (
    <WorkspaceTabStripFrame empty={empty}>
      <WorkspaceTabStripList
        tabs={tabs}
        activeId={activeId}
        editingTabId={editingTabId}
        agentOwnedTabId={agentOwnedTabId}
        workingTabIds={workingTabIds}
        manifest={iconManifest}
        tabRefs={tabRefs}
        tabContainerRefs={tabContainerRefs}
        onActivate={onActivate}
        onKeyDown={onTabKeyDown}
        onOpenContextMenu={openContextMenu}
        onClose={closeWorkspaceTab}
        getDetach={getDetach}
        renderTabAccessory={renderTabAccessory}
      />
      {renderTrailingAccessory?.()}
      {editingTab && <WorkspaceTabTitleEditor anchor={() => tabContainerRefs.current.get(editingTab.id) ?? null} title={editingTitle} originalTitle={editingTab.title} onTitleChange={setEditingTitle} onCommit={finishRename} onCancel={cancelRename} />}
      <WorkspaceTabStripMenus
        tabs={tabs}
        contextMenu={contextMenu}
        createMenu={createMenu}
        createButtonRef={createButtonRef}
        tabRefs={tabRefs}
        empty={empty}
        allowNewChat={allowNewChat}
        canUseTerminals={canUseTerminals}
        onDismissContextMenu={() => setContextMenu(null)}
        onDismissCreateMenu={() => setCreateMenu(null)}
        onToggleCreateMenu={toggleCreateMenu}
        onClose={closeWorkspaceTab}
        onRequestRename={beginRename}
        onTogglePin={onTogglePin}
        onSplit={onSplit}
        onNewTerminal={onNewTerminal}
        onNewMarkdown={onNewMarkdown}
        onNewBrowser={onNewBrowser}
        onNewCanvas={onNewCanvas}
        onNewArtifact={onNewArtifact}
        onNewHarnessChat={onNewHarnessChat}
        onNewTerminalAgent={onNewTerminalAgent}
        onManageAgents={onManageAgents}
        onCreateWorkspaceTab={createWorkspaceTab}
      />
    </WorkspaceTabStripFrame>
  );
}
