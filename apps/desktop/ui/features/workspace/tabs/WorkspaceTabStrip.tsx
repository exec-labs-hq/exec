import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { stripVisibleTabs } from './model/delegated-tabs.js';
import { useWorkspaceTabStripState } from './useWorkspaceTabStripState.js';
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
  onNewEditor?: () => void;
  onImportMotion?: () => void;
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
  /** True for the strip at the window's left edge, which clears the traffic lights over a collapsed sidebar. */
  leading?: boolean;
  /** Optional control after the create button, such as the files panel toggle. */
  renderEndControl?: () => React.ReactNode;
  /** Window drag handlers for the strip background, used while the strip is the top row. */
  onBackgroundMouseDown?: React.MouseEventHandler<HTMLElement>;
  onBackgroundDoubleClick?: React.MouseEventHandler<HTMLElement>;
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
  onNewEditor,
  onImportMotion,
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
  renderEndControl,
  leading = false,
  onBackgroundMouseDown,
  onBackgroundDoubleClick,
}: WorkspaceTabStripProps): React.JSX.Element {
  // All workspace tabs are visible in the single view panel so they can be
  // seen, switched to, and closed directly without hidden background tabs.
  const tabs = stripVisibleTabs(allTabs, activeId);
  const state = useWorkspaceTabStripState({ tabs, activeId, onActivate, onClose, onRename });
  // An empty strip is not a container of anything: it drops its hairline and
  // its surface so the canvas below reads as one uninterrupted space, and the
  // create control becomes the single deliberate object in the row.
  const empty = tabs.length === 0;

  return (
    <WorkspaceTabStripFrame empty={empty} leading={leading} onMouseDown={onBackgroundMouseDown} onDoubleClick={onBackgroundDoubleClick}>
      <WorkspaceTabStripList
        tabs={tabs}
        activeId={activeId}
        editingTabId={state.editingTabId}
        agentOwnedTabId={agentOwnedTabId}
        workingTabIds={workingTabIds}
        manifest={state.iconManifest}
        tabRefs={state.tabRefs}
        tabContainerRefs={state.tabContainerRefs}
        onActivate={onActivate}
        onKeyDown={state.onTabKeyDown}
        onOpenContextMenu={state.openContextMenu}
        onClose={state.closeWorkspaceTab}
        getDetach={getDetach}
        renderTabAccessory={renderTabAccessory}
      />
      {renderTrailingAccessory?.()}
      {state.editingTab && (
        <WorkspaceTabTitleEditor
          anchor={() => state.tabContainerRefs.current.get(state.editingTab!.id) ?? null}
          title={state.editingTitle}
          originalTitle={state.editingTab.title}
          onTitleChange={state.setEditingTitle}
          onCommit={state.finishRename}
          onCancel={state.cancelRename}
        />
      )}
      <WorkspaceTabStripMenus
        tabs={tabs}
        contextMenu={state.contextMenu}
        createMenu={state.createMenu}
        createButtonRef={state.createButtonRef}
        tabRefs={state.tabRefs}
        empty={empty}
        allowNewChat={allowNewChat}
        canUseTerminals={canUseTerminals}
        onDismissContextMenu={() => state.setContextMenu(null)}
        onDismissCreateMenu={() => state.setCreateMenu(null)}
        onToggleCreateMenu={state.toggleCreateMenu}
        onClose={state.closeWorkspaceTab}
        onRequestRename={state.beginRename}
        onTogglePin={onTogglePin}
        onSplit={onSplit}
        onNewTerminal={onNewTerminal}
        onNewMarkdown={onNewMarkdown}
        onNewBrowser={onNewBrowser}
        onNewCanvas={onNewCanvas}
        onNewEditor={onNewEditor}
        onImportMotion={onImportMotion}
        onNewArtifact={onNewArtifact}
        onNewHarnessChat={onNewHarnessChat}
        onNewTerminalAgent={onNewTerminalAgent}
        onManageAgents={onManageAgents}
        onCreateWorkspaceTab={state.createWorkspaceTab}
      />
      {renderEndControl?.()}
    </WorkspaceTabStripFrame>
  );
}
