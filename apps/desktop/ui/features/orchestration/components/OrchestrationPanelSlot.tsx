import { workerChatSessionId, type RunView, type WorkerView } from '../model/contracts.js';
import { OrchestrationTreePanel } from './OrchestrationTreePanel.js';

export interface OrchestrationPanelSlotProps {
  run: RunView;
  anchor: HTMLElement | null;
  onAnchorChange: (anchor: HTMLElement | null) => void;
  onOpenConversation: (conversationId: string) => void;
  onOpenWorker: (worker: WorkerView) => void;
}

/**
 * The agents panel of one run. It opens from the bar's View button.
 */
export function OrchestrationPanelSlot({
  run,
  anchor,
  onAnchorChange,
  onOpenConversation,
  onOpenWorker,
}: OrchestrationPanelSlotProps): React.JSX.Element {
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
