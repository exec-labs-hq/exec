/**
 * A terminal as a center workspace surface: a shell, or one Terminal agent.
 *
 * Design PRD: `planning/design-prd/2026-09-07-chat-and-terminal-agents.md`.
 *
 * The tab strip already shows the agent's name and close control, so the
 * terminal body starts directly with the terminal instead of repeating chrome.
 */
import { agentStatusCopy } from '../agent-readiness.js';
import type { AgentReason } from '../../shared/ipc.js';
import { restartTerminalSession, TerminalPane, useTerminalSessionState } from './TerminalPane.js';
import type { TerminalLaunch } from './terminal-sessions.js';

interface TerminalViewProps {
  slotId: string;
  title: string;
  threadId: string;
  cwd: string;
  launch?: TerminalLaunch;
  /** Close this workspace tab. */
  onClose?: () => void;
}

export function TerminalView({
  slotId,
  title,
  threadId,
  cwd,
  launch = { kind: 'shell' },
  onClose,
}: TerminalViewProps): React.JSX.Element {
  const session = useTerminalSessionState(threadId, slotId);
  const isAgent = launch.kind === 'agent';
  const agentName = launch.kind === 'agent' ? launch.agentName : title;
  const stopped = session?.state === 'closed';
  const starting = session?.state === 'starting' || session?.state === 'idle';

  const failure = session?.lastFailure ?? null;
  const failureCopy = failure
    ? agentStatusCopy(agentName, 'error', failure as AgentReason)
    : null;
  // A removed or disabled definition cannot be restarted, so offering the
  // button would be a promise the next click could not keep.
  const canRestart =
    stopped && failure !== 'definition_unavailable' && failure !== 'disabled';

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="min-h-0 flex-1">
        <TerminalPane
          slotId={slotId}
          threadId={threadId}
          cwd={cwd}
          launch={launch}
          active
          bottomGutter="0px"
        />
      </div>

      {/* The buffer is preserved above: an agent's last words are usually the
          explanation, and clearing the screen on exit would discard them. */}
      {isAgent && stopped ? (
        <div
          role="status"
          aria-live="polite"
          className="flex h-9 shrink-0 items-center gap-2 border-t border-border px-3 text-[11px]"
        >
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {failureCopy ? failureCopy.sentence : `${agentName} stopped.`}
          </span>
          {canRestart ? (
            <button
              type="button"
              onClick={() => restartTerminalSession(threadId, slotId)}
              className="shrink-0 rounded-sm px-2 py-1 text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
            >
              Restart
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="shrink-0 rounded-sm px-2 py-1 text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
            >
              Close
            </button>
          ) : null}
        </div>
      ) : null}

      {isAgent && starting ? (
        <div
          role="status"
          aria-live="polite"
          className="flex h-9 shrink-0 items-center border-t border-border px-3 text-[11px] text-muted-foreground"
        >
          {`Starting ${agentName}...`}
        </div>
      ) : null}
    </div>
  );
}
