import { Icon } from '@astryxdesign/core/Icon';
import { createPortal } from 'react-dom';
import { HarnessIcon } from '../../../../agents/public.js';
import { SettingsGlyph } from '../../../../../components/icons/index.js';
import { WorkspaceMenuDivider, WorkspaceMenuRow } from '../../../components/WorkspacePopoverMenu.js';
import type { WorkspaceTabCreateMenuProps, WorkspaceTabCreateMenuTarget } from '../model.js';
import { MENU_WIDTH, SUBMENU_WIDTH, VIEWPORT_MARGIN, useWorkspaceTabCreateMenu } from '../hooks/useWorkspaceTabCreateMenu.js';

type CreateMenuController = ReturnType<typeof useWorkspaceTabCreateMenu>;

function SectionLabel({ children }: { children: string }): React.JSX.Element {
  return <p className="px-2 pb-0.5 pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">{children}</p>;
}

function QuietRow({ children }: { children: string }): React.JSX.Element {
  return <p className="px-2 py-1.5 type-hint normal-case tracking-normal text-muted-foreground">{children}</p>;
}

function AgentRow({ icon, label, onSelect }: { icon: string; label: string; onSelect: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      title={label}
      onClick={onSelect}
      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
    >
      <HarnessIcon harnessId={icon} label="" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

/** The portalled agent selector preserves safe-triangle hover and keyboard focus behavior. */
export function WorkspaceTabCreateAgentMenu({
  target,
  onManageAgents,
  controller,
}: Pick<WorkspaceTabCreateMenuProps, 'onManageAgents'> & {
  target: WorkspaceTabCreateMenuTarget;
  controller: CreateMenuController;
}): React.JSX.Element | null {
  if (!controller.submenuOpen) return null;

  const rowRect = controller.agentsRowRef.current?.getBoundingClientRect();
  const initialLeft = rowRect
    ? Math.min(rowRect.right + 2, window.innerWidth - SUBMENU_WIDTH - VIEWPORT_MARGIN)
    : Math.min(target.x + MENU_WIDTH + 2, window.innerWidth - SUBMENU_WIDTH - VIEWPORT_MARGIN);
  const initialTop = rowRect ? Math.max(VIEWPORT_MARGIN, rowRect.top - 4) : Math.max(VIEWPORT_MARGIN, target.y);

  return createPortal(
    <div
      ref={controller.submenuRef}
      role="menu"
      aria-label="Agents"
      onKeyDown={controller.onSubmenuKeyDown}
      onMouseEnter={controller.openSubmenu}
      onMouseLeave={controller.scheduleCloseSubmenu}
      className="fixed z-[95] overflow-hidden rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating"
      style={{ left: controller.submenuPlacement?.x ?? initialLeft, top: controller.submenuPlacement?.y ?? initialTop, width: SUBMENU_WIDTH }}
    >
      <div className="max-h-[300px] overflow-y-auto">
        <SectionLabel>Managed agents</SectionLabel>
        {controller.loading && controller.chatAgents.length === 0 ? (
          <QuietRow>Loading agents...</QuietRow>
        ) : controller.chatAgents.length === 0 ? (
          <QuietRow>No ready managed agents</QuietRow>
        ) : controller.chatAgents.map((agent) => (
          <AgentRow key={agent.harnessId} icon={agent.harnessId} label={agent.displayName} onSelect={() => controller.startChat(agent.harnessId, agent.models)} />
        ))}
        <SectionLabel>Terminal agents</SectionLabel>
        {!controller.canUseTerminals ? (
          <QuietRow>Open a Project to use terminals.</QuietRow>
        ) : controller.loading && controller.terminalAgents.length === 0 ? (
          <QuietRow>Loading agents...</QuietRow>
        ) : controller.terminalAgents.length === 0 ? (
          <QuietRow>No ready terminal agents</QuietRow>
        ) : controller.terminalAgents.map((agent) => (
          <AgentRow key={agent.id} icon={agent.icon} label={agent.displayName} onSelect={() => controller.startTerminalAgent(agent.id, agent.displayName, agent.icon)} />
        ))}
      </div>
      <WorkspaceMenuDivider />
      <WorkspaceMenuRow
        label={controller.nothingReady ? 'Set up a coding agent' : 'Manage agents'}
        icon={SettingsGlyph}
        onClick={() => controller.invoke(onManageAgents)}
      />
    </div>,
    document.body,
  );
}
