import { ErrorNotice } from '../../../../../../components/ErrorNotice.js';
import type { DocumentAgentRecovery } from '../../../agent/model/contracts.js';

/** The one recovery action group for a document-agent turn held after failure. */
export function DocumentComposerRecovery({ recovery }: {
  recovery: DocumentAgentRecovery;
}): React.JSX.Element | null {
  return (
    <ErrorNotice
      persistent
      title={recovery.message}
      action={{ label: recovery.retryLabel, onClick: recovery.onRetry }}
      secondaryAction={
        recovery.onKeepAgentText
          ? { label: "Keep the agent's version", onClick: recovery.onKeepAgentText }
          : undefined
      }
    />
  );
}
