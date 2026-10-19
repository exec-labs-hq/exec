import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import type { ProcessingChat } from '../model/processing.js';
import { processingView, sessionLabel } from '../model/processing-view.js';
import { memoryRouteForProcessingSession } from '../model/routes.js';
import { ProcessingActions } from './ProcessingActions.js';
import { ProcessingToken } from './ProcessingToken.js';
import { ProjectToken } from './ProjectToken.js';

export interface ProcessingRowProps {
  chat: ProcessingChat;
  /** Only in lists that span projects: the name, or `null` for a chat with none. */
  projectName?: string | null;
  pendingId: string | null;
  onProcess: (trajectoryId: string) => void;
  onSkip: (trajectoryId: string) => void;
  onNavigate: (route: string) => void;
}

/** One chat in the Processing list: its name, what happened, and on the right its state and what can be done. */
export function ProcessingRow({
  chat, projectName, pendingId, onProcess, onSkip, onNavigate,
}: ProcessingRowProps): React.JSX.Element {
  const id = chat.processing.trajectory_id;
  const view = processingView(chat.processing);
  const title = sessionLabel(chat.native_session_id);
  const agent = formatMemoryAgentName(chat.harness_id);
  const hasDetails = projectName !== undefined || Boolean(view.message || view.detail);
  return (
    <div className="group relative flex min-w-0 items-center gap-3 px-3.5 py-3 transition-colors duration-(--duration-fast) interactive-surface has-[:focus-visible]:bg-overlay-hover">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/50">
        <HarnessIcon harnessId={chat.harness_id} label={agent} size="sm" />
      </div>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          aria-label={`Open session ${chat.native_session_id}`}
          title={title}
          className="block w-full truncate text-left type-caption font-semibold text-foreground after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring forced-colors:focus-visible:after:outline"
          onClick={() => onNavigate(memoryRouteForProcessingSession(id))}
        >
          {title}
        </button>
        {hasDetails && (
          <div className="mt-1 flex min-w-0 items-center gap-2 type-hint normal-case tracking-normal text-muted-foreground">
            {projectName !== undefined && <ProjectToken name={projectName} />}
            <span className="min-w-0 truncate">{[view.message, view.detail].filter(Boolean).join(' ')}</span>
          </div>
        )}
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-2">
        <ProcessingToken view={view} />
        <ProcessingActions
          view={view}
          subject={title}
          busy={pendingId === id}
          disabled={pendingId !== null}
          onProcess={() => onProcess(id)}
          onSkip={() => onSkip(id)}
          onOpen={onNavigate}
        />
      </div>
    </div>
  );
}
