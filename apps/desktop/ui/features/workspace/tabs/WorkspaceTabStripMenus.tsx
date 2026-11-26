import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { MutableRefObject } from 'react';

import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { NewGlyph } from '../../../components/icons/index.js';
import { WorkspaceTabContextMenu } from './context-menu/WorkspaceTabContextMenu.js';
import type { WorkspaceTabMenuTarget } from './context-menu/model.js';
import { WorkspaceTabCreateMenu } from './create-menu/components/WorkspaceTabCreateMenu.js';
import type { WorkspaceTabCreateMenuTarget } from './create-menu/model.js';

interface WorkspaceTabStripMenusProps {
  tabs: WorkspaceTab[];
  contextMenu: WorkspaceTabMenuTarget | null;
  createMenu: WorkspaceTabCreateMenuTarget | null;
  createButtonRef: MutableRefObject<HTMLButtonElement | null>;
  tabRefs: MutableRefObject<Map<string, HTMLButtonElement>>;
  empty: boolean;
  allowNewChat: boolean;
  canUseTerminals: boolean;
  onDismissContextMenu: () => void;
  onDismissCreateMenu: () => void;
  onToggleCreateMenu: (target: WorkspaceTabCreateMenuTarget) => void;
  onClose: (id: string) => void;
  onRequestRename: (id: string) => void;
  onTogglePin: (id: string) => void;
  onSplit: (id: string, side: 'left' | 'right') => void;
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
  onCreateWorkspaceTab: (action: () => void) => void;
}

/** Anchored menus retain their existing keyboard focus and mutation behavior. */
export function WorkspaceTabStripMenus({
  tabs,
  contextMenu,
  createMenu,
  createButtonRef,
  tabRefs,
  empty,
  allowNewChat,
  canUseTerminals,
  onDismissContextMenu,
  onDismissCreateMenu,
  onToggleCreateMenu,
  onClose,
  onRequestRename,
  onTogglePin,
  onSplit,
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
  onCreateWorkspaceTab,
}: WorkspaceTabStripMenusProps): React.JSX.Element {
  return (
    <>
      {allowNewChat && (
        <Tooltip content="New workspace tab" hasHoverIndication={false}>
          <button
            ref={createButtonRef}
            type="button"
            aria-label="New workspace tab"
            aria-haspopup="menu"
            aria-expanded={createMenu !== null}
            onClick={() => {
              const rect = createButtonRef.current?.getBoundingClientRect();
              if (!rect) return;
              onToggleCreateMenu({ x: rect.right, y: rect.bottom + 4 });
            }}
            className={
              'flex shrink-0 self-center items-center justify-center rounded-sm outline-none '
              + 'transition-colors duration-(--duration-fast) focus-visible:outline-none '
              + (empty
                ? 'h-7 w-7 border border-border bg-muted text-muted-foreground interactive-surface hover:text-foreground'
                : 'h-6 w-6 border border-border bg-muted/60 text-muted-foreground interactive-surface hover:text-foreground')
            }
          >
            <Icon icon={NewGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      )}
      <WorkspaceTabContextMenu
        target={contextMenu}
        tab={contextMenu ? tabs.find((tab) => tab.id === contextMenu.id) ?? null : null}
        trigger={() => contextMenu ? tabRefs.current.get(contextMenu.id) ?? null : null}
        onDismiss={onDismissContextMenu}
        onClose={onClose}
        onRequestRename={onRequestRename}
        onTogglePin={onTogglePin}
        onSplit={onSplit}
      />
      <WorkspaceTabCreateMenu
        target={createMenu}
        trigger={() => createButtonRef.current}
        onDismiss={onDismissCreateMenu}
        onNewTerminal={() => onCreateWorkspaceTab(onNewTerminal)}
        onNewMarkdown={() => onCreateWorkspaceTab(onNewMarkdown)}
        onNewBrowser={() => onCreateWorkspaceTab(onNewBrowser)}
        onNewCanvas={() => onCreateWorkspaceTab(onNewCanvas)}
        onNewEditor={onNewEditor ? () => onCreateWorkspaceTab(onNewEditor) : undefined}
        onImportMotion={onImportMotion}
        onNewArtifact={onNewArtifact ? () => onCreateWorkspaceTab(onNewArtifact) : undefined}
        onNewHarnessChat={(harnessId, modelId) => onCreateWorkspaceTab(() => onNewHarnessChat(harnessId, modelId))}
        onNewTerminalAgent={(agentId, agentName, icon) =>
          onCreateWorkspaceTab(() => onNewTerminalAgent(agentId, agentName, icon))
        }
        onManageAgents={onManageAgents}
        canUseTerminals={canUseTerminals}
      />
    </>
  );
}
