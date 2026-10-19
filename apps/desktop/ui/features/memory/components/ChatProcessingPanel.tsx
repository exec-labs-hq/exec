import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { SettingsGroup } from '../../settings/public.js';
import type { ChatProcessing } from '../model/chat-processing.js';
import { processingView, sessionLabel } from '../model/processing-view.js';
import { ProcessingActions } from './ProcessingActions.js';
import { ProcessingToken } from './ProcessingToken.js';

export interface ChatProcessingPanelProps {
  chat: ChatProcessing;
  nativeSessionId: string;
  pending: boolean;
  error: string | null;
  onProcess: () => void;
  onSkip: () => void;
  onOpen: (route: string) => void;
  onDismissError: () => void;
}

/** The chat's processing state, with what is worth saying about it and what can be done. */
export function ChatProcessingPanel({
  chat, nativeSessionId, pending, error, onProcess, onSkip, onOpen, onDismissError,
}: ChatProcessingPanelProps): React.JSX.Element {
  const view = processingView(chat);
  return (
    <SettingsGroup title="Memory processing">
      <div className="flex items-center justify-between gap-4 px-3.5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProcessingToken view={view} />
          {(view.message || view.detail) && (
            <div className="min-w-0">
              {view.message && <p role="status" className="type-caption font-medium text-foreground">{view.message}</p>}
              {view.detail && <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">{view.detail}</p>}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ProcessingActions
            view={view}
            subject={sessionLabel(nativeSessionId)}
            busy={pending}
            disabled={pending}
            onProcess={onProcess}
            onSkip={onSkip}
            onOpen={onOpen}
          />
        </div>
      </div>
      {error && <div className="px-3.5 pb-3"><ErrorNotice title={error} onDismiss={onDismissError} /></div>}
    </SettingsGroup>
  );
}
