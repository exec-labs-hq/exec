import type { JSX } from 'react';

import { WorkspacePopoverMenu } from '../../components/WorkspacePopoverMenu.js';
import {
  AGENT_SESSIONS_COPY as COPY,
  useAgentSessionPaneController,
} from '../../../agent-sessions/right-panel/public.js';

type AgentSessionPaneController = ReturnType<typeof useAgentSessionPaneController>;

/** Overflow actions for one selected session row. */
export function AgentSessionsMenu({
  controller,
}: {
  controller: AgentSessionPaneController;
}): JSX.Element | null {
  const { menu } = controller;
  if (!menu) return null;

  return (
    <WorkspacePopoverMenu
      target={menu.at}
      width={200}
      ariaLabel={`Actions for ${menu.session.title}`}
      trigger={controller.menuTrigger}
      onDismiss={controller.dismissMenu}
    >
      <button
        type="button"
        role="menuitem"
        onClick={controller.resumeFromMenu}
        disabled={menu.session.resume !== 'available'}
        className={MENU_ITEM}
      >
        {COPY.resume}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={controller.continueFromMenu}
        disabled={!menu.session.canContinue}
        className={MENU_ITEM}
      >
        {COPY.continue}
      </button>
    </WorkspacePopoverMenu>
  );
}

const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12.5px] text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-40';
