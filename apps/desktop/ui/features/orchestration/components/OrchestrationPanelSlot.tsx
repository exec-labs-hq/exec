import { useEffect } from 'react';

import { workerChatSessionId, type RunView, type WorkerView } from '../model/contracts.js';
import { useOptionalOrchestration } from '../runtime/useOrchestration.js';
import { OrchestrationTreePanel } from './OrchestrationTreePanel.js';

export interface OrchestrationPanelSlotProps {
  run: RunView;
  anchor: HTMLElement | null;
  /** Where the panel opens when something outside the bar asked for it. */
  requestAnchor: () => HTMLElement | null;
  onAnchorChange: (anchor: HTMLElement | null) => void;
  onOpenConversation: (conversationId: string) => void;
  onOpenWorker: (worker: WorkerView) => void;
}

/**
 * The agents panel of one run. It opens from the bar's View button, or when
 * the sidebar asked for this run's workspace, and the request is used up once.
 */
export function OrchestrationPanelSlot({
  run,
  anchor,
  requestAnchor,
  onAnchorChange,
  onOpenConversation,
  onOpenWorker,
}: OrchestrationPanelSlotProps): React.JSX.Element {
  const orchestration = useOptionalOrchestration();
  const requested = orchestration?.agentsPanelThreadId === run.threadId;
  const clear = orchestration?.clearAgentsPanelRequest;

  useEffect(() => {
    if (!requested) return;
    onAnchorChange(requestAnchor());
    clear?.();
  }, [requested, clear, onAnchorChange, requestAnchor]);

  return (
    <OrchestrationTreePanel
      run={run}
      anchor={anchor}
      onClose={() => onAnchorChange(null)}
      onOpenNode={(worker) => {
        if (worker.parentWorkerId === null) {
          if (run.parentConversationId) onOpenConversation(run.parentConversationId);
        } else {
          const chatSessionId = workerChatSessionId(worker);
          if (chatSessionId) onOpenConversation(chatSessionId);
          else onOpenWorker(worker);
        }
      }}
    />
  );
}
