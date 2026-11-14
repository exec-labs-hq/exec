import { Icon } from '@astryxdesign/core/Icon';
import {
  AgentSettingsGlyph,
  ArtifactsGlyph,
  BrowserGlyph,
  CanvasGlyph,
  ChevronRightGlyph,
  DocumentGlyph,
  ToolGlyph,
} from '../../../../../components/icons/index.js';
import { WorkspaceMenuDivider, WorkspaceMenuRow, WorkspacePopoverMenu } from '../../../components/WorkspacePopoverMenu.js';
import type { WorkspaceTabCreateMenuProps, WorkspaceTabCreateMenuTarget } from '../model.js';
import { useWorkspaceTabCreateMenu } from '../hooks/useWorkspaceTabCreateMenu.js';

type CreateMenuController = ReturnType<typeof useWorkspaceTabCreateMenu>;
type CreateActions = Pick<WorkspaceTabCreateMenuProps, 'onDismiss' | 'onNewBrowser' | 'onNewMarkdown' | 'onNewTerminal' | 'onNewCanvas' | 'onNewArtifact' | 'trigger'>;

/** The compact primary menu keeps every creation action in one keyboardable list. */
export function WorkspaceTabCreatePrimaryMenu({
  target,
  controller,
  onNewBrowser,
  onNewCanvas,
  onNewArtifact,
  onNewMarkdown,
  onNewTerminal,
  trigger,
}: CreateActions & { target: WorkspaceTabCreateMenuTarget; controller: CreateMenuController }): React.JSX.Element {
  return (
    <WorkspacePopoverMenu
      target={target}
      width={248}
      ariaLabel="New workspace tab"
      trigger={trigger}
      onDismiss={controller.dismissMenu}
      additionalSafeNodes={() => [controller.submenuRef.current]}
    >
      <WorkspaceMenuRow label="New markdown" icon={DocumentGlyph} onClick={() => controller.invoke(onNewMarkdown)} onMouseEnter={controller.closeSubmenuImmediately} />
      <WorkspaceMenuRow label="New browser" icon={BrowserGlyph} onClick={() => controller.invoke(onNewBrowser)} onMouseEnter={controller.closeSubmenuImmediately} />
      <WorkspaceMenuRow label="New canvas" icon={CanvasGlyph} onClick={() => controller.invoke(onNewCanvas)} onMouseEnter={controller.closeSubmenuImmediately} />
      {onNewArtifact && (
        <WorkspaceMenuRow label="New artifact" icon={ArtifactsGlyph} onClick={() => controller.invoke(onNewArtifact)} onMouseEnter={controller.closeSubmenuImmediately} />
      )}
      {controller.canUseTerminals && (
        <WorkspaceMenuRow label="New terminal" icon={ToolGlyph} onClick={() => controller.invoke(onNewTerminal)} onMouseEnter={controller.closeSubmenuImmediately} />
      )}
      <WorkspaceMenuDivider />
      <WorkspaceMenuRow
        buttonRef={controller.agentsRowRef}
        label="Agents"
        icon={AgentSettingsGlyph}
        active={controller.submenuOpen}
        ariaHasPopup="menu"
        ariaExpanded={controller.submenuOpen}
        trailing={<Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />}
        onClick={controller.activateSubmenu}
        onMouseEnter={controller.openSubmenu}
        onMouseLeave={controller.scheduleCloseSubmenu}
        onKeyDown={controller.onAgentsKeyDown}
      />
    </WorkspacePopoverMenu>
  );
}
