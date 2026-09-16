/** A terminal as a center Workspace surface, with agent recovery controls. */
import { agentStatusCopy } from '../../agents/public.js';
import type { AgentReason } from '../../../platform/tauri/terminal/catalog.js';
import { TerminalPane } from './TerminalPane.js';
import { restartTerminalSession, useTerminalSessionState } from '../runtime/useTerminalSessionState.js';
import type { TerminalLaunch } from '../runtime/session-owner/contracts.js';

export interface TerminalViewProps {
  slotId: string;
  title: string;
  threadId: string;
  cwd: string;
  launch?: TerminalLaunch;
  onClose?: () => void;
}

export function TerminalView({
  slotId, title, threadId, cwd, launch = { kind: 'shell' }, onClose,
}: TerminalViewProps): React.JSX.Element {
  const session = useTerminalSessionState(threadId, slotId);
  const isAgent = launch.kind === 'agent';
  const agentName = launch.kind === 'agent' ? launch.agentName : title;
  const stopped = session?.state === 'closed';
  const starting = session?.state === 'starting' || session?.state === 'idle';
  const failure = session?.lastFailure ?? null;
  const failureCopy = failure ? agentStatusCopy(agentName, 'error', failure as AgentReason) : null;
  const canRestart = stopped && failure !== 'definition_unavailable' && failure !== 'disabled';
  return <div className="flex h-full min-h-0 flex-col bg-background">
    <div className="min-h-0 flex-1"><TerminalPane slotId={slotId} threadId={threadId} cwd={cwd} launch={launch} active bottomGutter="0px" /></div>
    {isAgent && stopped ? <div role="status" aria-live="polite" className="flex h-9 shrink-0 items-center gap-2 border-t border-border px-3 text-[11px]">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{failureCopy ? failureCopy.sentence : `${agentName} stopped.`}</span>
      {canRestart ? <button type="button" onClick={() => restartTerminalSession(threadId, slotId)} className="shrink-0 rounded-sm px-2 py-1 text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted">Restart</button> : null}
      {onClose ? <button type="button" onClick={onClose} className="shrink-0 rounded-sm px-2 py-1 text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted">Close</button> : null}
    </div> : null}
    {isAgent && starting ? <div role="status" aria-live="polite" className="flex h-9 shrink-0 items-center border-t border-border px-3 text-[11px] text-muted-foreground">{`Starting ${agentName}...`}</div> : null}
  </div>;
}
