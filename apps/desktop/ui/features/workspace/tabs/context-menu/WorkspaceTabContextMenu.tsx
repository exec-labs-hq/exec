/** Native-feeling context menu for one open workspace tab. */
import {
  EditGlyph,
  EndGlyph,
  PanelToggleGlyph,
  PinGlyph,
  SidebarToggleGlyph,
} from '../../../../components/icons/index.js';
import { WorkspaceMenuDivider, WorkspaceMenuRow, WorkspacePopoverMenu } from '../../components/WorkspacePopoverMenu.js';
import type { WorkspaceTabMenuTarget } from './model.js';

const MENU_WIDTH = 224;

export function WorkspaceTabContextMenu({
  target,
  tab,
  trigger,
  onClose,
  onRequestRename,
  onTogglePin,
  onSplit,
  onDismiss,
}: {
  target: WorkspaceTabMenuTarget | null;
  tab: { id: string; title: string; kind: string; pinned?: boolean } | null;
  trigger: () => HTMLElement | null;
  onClose: (id: string) => void;
  onRequestRename: (id: string) => void;
  onTogglePin: (id: string) => void;
  onSplit: (id: string, side: 'left' | 'right') => void;
  onDismiss: () => void;
}): React.JSX.Element | null {
  if (!target || !tab || target.id !== tab.id) return null;
  const isPlan = tab.kind === 'plan';

  const invoke = (action: (id: string) => void): void => {
    action(tab.id);
    onDismiss();
    window.requestAnimationFrame(() => trigger()?.focus());
  };

  return (
    <WorkspacePopoverMenu
      target={target}
      width={MENU_WIDTH}
      ariaLabel={`Actions for ${tab.title}`}
      trigger={trigger}
      onDismiss={onDismiss}
    >
      {!isPlan && (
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
      <WorkspaceMenuDivider />
      <WorkspaceMenuRow label="Close" icon={EndGlyph} onClick={() => invoke(onClose)} />
      {!isPlan && (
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
