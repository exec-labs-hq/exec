import type { WorkspaceTabCreateMenuProps } from '../model.js';
import { useWorkspaceTabCreateMenu } from '../hooks/useWorkspaceTabCreateMenu.js';
import { WorkspaceTabCreateAgentMenu } from './WorkspaceTabCreateAgentMenu.js';
import { WorkspaceTabCreatePrimaryMenu } from './WorkspaceTabCreatePrimaryMenu.js';

/** The workspace plus-menu composes a primary list and a guarded agent submenu. */
export function WorkspaceTabCreateMenu(props: WorkspaceTabCreateMenuProps): React.JSX.Element | null {
  const controller = useWorkspaceTabCreateMenu(props);
  if (!props.target) return null;
  return (
    <>
      <WorkspaceTabCreatePrimaryMenu {...props} target={props.target} controller={controller} />
      <WorkspaceTabCreateAgentMenu target={props.target} onManageAgents={props.onManageAgents} controller={controller} />
    </>
  );
}
