import type { KeyboardEvent, MutableRefObject, MouseEvent } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { isEditorSurface } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { IconManifest } from '../files/model/material-icons.js';
import { WorkspaceTabItem, WorkspaceTabListFrame } from './WorkspaceTabItem.js';
import { WorkspaceTabStripIcon } from './WorkspaceTabStripIcon.js';

interface WorkspaceTabStripListProps {
  tabs: WorkspaceTab[];
  activeId: string;
  editingTabId: string | null;
  agentOwnedTabId: string | null;
  /** Tabs whose agent is currently working, drawn as a living underline. */
  workingTabIds: ReadonlySet<string>;
  manifest: IconManifest | null;
  tabRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
  tabContainerRefs: MutableRefObject<Map<string, HTMLDivElement>>;
  onActivate: (id: string) => void;
  onKeyDown: (event: KeyboardEvent, index: number) => void;
  onOpenContextMenu: (tab: WorkspaceTab, event: MouseEvent) => void;
  onClose: (id: string) => void;
  /** Returns undefined for tabs that cannot open in their own window. */
  getDetach?: (tab: WorkspaceTab) => (() => void) | undefined;
  /** Per-tab chrome owned by another feature, such as the worker badge. */
  renderTabAccessory?: (tab: WorkspaceTab, active: boolean) => React.ReactNode;
}

/** The tablist remains purely visual while strip actions stay in its controller. */
export function WorkspaceTabStripList({
  tabs,
  activeId,
  editingTabId,
  agentOwnedTabId,
  workingTabIds,
  manifest,
  tabRefs,
  tabContainerRefs,
  onActivate,
  onKeyDown,
  onOpenContextMenu,
  onClose,
  getDetach,
  renderTabAccessory,
}: WorkspaceTabStripListProps): React.JSX.Element {
  return (
    <WorkspaceTabListFrame label="Open chats and files">
      {tabs.map((tab, index) => {
        const active = tab.id === activeId;
        const accessory = renderTabAccessory?.(tab, active) ?? null;
        const editing = tab.id === editingTabId;
        const agentOwned = tab.id === agentOwnedTabId;
        const isAgentTab = tab.kind === 'chat' || tab.kind === 'terminal';
        const working = isAgentTab && workingTabIds.has(tab.id);
        const delegated = isAgentTab && tab.delegation !== undefined;
        const hasErrors = (tab.kind === 'edit' || tab.kind === 'diff') && tab.hasErrors;
        const contextLabel = tab.kind === 'diff' ? 'Working Tree' : null;
        // A Markdown draft counts as unsaved even when it is empty: it is not
        // on disk at all, and the dot is the only thing that says so.
        const dirty = tab.kind === 'markdown'
          ? tab.path === null || tab.content !== tab.savedContent
          : tab.kind === 'edit' || tab.kind === 'diff' ? tab.dirty : false;
        const typeLabel = tab.kind === 'chat'
          ? 'chat'
          : tab.kind === 'diff'
            ? 'diff'
          : tab.kind === 'terminal'
            ? 'terminal'
          : tab.kind === 'canvas'
            ? isEditorSurface(tab) ? 'video editor' : 'canvas'
          : tab.kind === 'artifact'
            ? 'artifact'
          : tab.kind === 'preview'
            ? 'video preview'
          : tab.kind === 'markdown'
            ? 'markdown document'
            : 'file';
        return (
          <WorkspaceTabItem
            key={tab.id}
            title={tab.title}
            active={active}
            ariaLabel={`${tab.title}${contextLabel ? ` [${contextLabel}]` : ''}, ${typeLabel}${agentOwned ? ', an agent is editing this document' : ''}${hasErrors ? ', contains errors' : ''}`}
            icon={<WorkspaceTabStripIcon tab={tab} manifest={manifest} />}
            editing={editing}
            hasErrors={hasErrors}
            dirty={dirty}
            agentOwned={agentOwned}
            pinned={tab.pinned}
            contextLabel={contextLabel}
            delegated={delegated}
            working={working}
            accessory={accessory}
            containerRef={(node) => {
              if (node) tabContainerRefs.current.set(tab.id, node);
              else tabContainerRefs.current.delete(tab.id);
            }}
            buttonRef={(node) => {
              if (node) tabRefs.current.set(tab.id, node);
              else tabRefs.current.delete(tab.id);
            }}
            onActivate={() => onActivate(tab.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onContextMenu={(event) => onOpenContextMenu(tab, event)}
            onClose={() => onClose(tab.id)}
            onDetach={getDetach?.(tab)}
          />
        );
      })}
    </WorkspaceTabListFrame>
  );
}
