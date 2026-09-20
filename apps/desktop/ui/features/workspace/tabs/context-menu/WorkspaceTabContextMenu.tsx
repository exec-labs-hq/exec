/** Native-feeling context menu for one open workspace tab. */
import {
  EditGlyph,
  EndGlyph,
  PanelToggleGlyph,
  PinGlyph,
  SidebarToggleGlyph,
  TargetGlyph,
} from '../../../../components/icons/index.js';
import { WorkspaceMenuDivider, WorkspaceMenuRow, WorkspacePopoverMenu } from '../../components/WorkspacePopoverMenu.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { WorkspaceTabMenuTarget } from './model.js';
import { useState } from 'react';

const MENU_WIDTH = 224;

export function WorkspaceTabContextMenu({
  target,
  tab,
  trigger,
  onClose,
  onRequestRename,
  onTogglePin,
  onSplit,
  onTrackConversation,
  onDismiss,
}: {
  target: WorkspaceTabMenuTarget | null;
  tab: WorkspaceTab | null;
  trigger: () => HTMLElement | null;
  onClose: (id: string) => void;
  onRequestRename: (id: string) => void;
  onTogglePin: (id: string) => void;
  onSplit: (id: string, side: 'left' | 'right') => void;
  onTrackConversation: (conversationId: string) => Promise<void>;
  onDismiss: () => void;
}): React.JSX.Element | null {
  const [tracking, setTracking] = useState(false);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  if (!target || !tab || target.id !== tab.id) return null;
  const isGoal = tab.kind === 'goal';
  const conversationId = tab.kind === 'chat' ? tab.sessionId : null;

  const invoke = (action: (id: string) => void): void => {
    action(tab.id);
    onDismiss();
    window.requestAnimationFrame(() => trigger()?.focus());
  };
  const track = async (): Promise<void> => {
    if (!conversationId || tracking) return;
    setTracking(true);
    setTrackingError(null);
    try {
      await onTrackConversation(conversationId);
      onDismiss();
      window.requestAnimationFrame(() => trigger()?.focus());
    } catch {
      setTrackingError("Couldn't track this conversation. Try again.");
    } finally {
      setTracking(false);
    }
  };

  return (
    <WorkspacePopoverMenu
      target={target}
      width={MENU_WIDTH}
      ariaLabel={`Actions for ${tab.title}`}
      trigger={trigger}
      onDismiss={onDismiss}
    >
      {!isGoal && (
        <>
          <WorkspaceMenuRow
            label="Move Tab to Split Right"
            icon={PanelToggleGlyph}
            onClick={() => invoke((id) => onSplit(id, 'right'))}
          />
          <WorkspaceMenuRow
            label="Move Tab to Split Left"
            icon={SidebarToggleGlyph}
            onClick={() => invoke((id) => onSplit(id, 'left'))}
          />
          <WorkspaceMenuDivider />
        </>
      )}
      <WorkspaceMenuRow
        label={tab.pinned ? 'Unpin Tab' : 'Pin Tab'}
        icon={PinGlyph}
        onClick={() => invoke(onTogglePin)}
      />
      {conversationId && (
        <>
          <WorkspaceMenuDivider />
          <WorkspaceMenuRow
            label={tracking ? 'Tracking...' : 'Track this'}
            icon={TargetGlyph}
            onClick={() => { void track(); }}
          />
        </>
      )}
      {trackingError && <p role="alert" className="px-2 py-1 type-caption text-danger">{trackingError}</p>}
      <WorkspaceMenuDivider />
      <WorkspaceMenuRow label="Close" icon={EndGlyph} onClick={() => invoke(onClose)} />
      {!isGoal && (
        <>
          <WorkspaceMenuDivider />
          <WorkspaceMenuRow
            label="Change Title"
            icon={EditGlyph}
            onClick={() => {
              onRequestRename(tab.id);
              onDismiss();
            }}
          />
        </>
      )}
    </WorkspacePopoverMenu>
  );
}
