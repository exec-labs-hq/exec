import { ErrorNotice } from '../../../components/ErrorNotice.js';

import type { HarnessStorageHealthState } from '../../../entities/harness/model/lifecycle.js';
import type { ServiceHealthPayload } from '../../../platform/tauri/event-contract.js';

export interface SystemStatusBannersProps {
  storageHealth: HarnessStorageHealthState;
  audioHealth: ServiceHealthPayload | undefined;
  coreHealth: ServiceHealthPayload | undefined;
  onRetryAudio: () => Promise<void>;
}

/**
 * Non-blocking storage and audio recovery notices for the workspace canvas.
 * Core and Voice gates remain independent root-owned recovery surfaces.
 */
export function SystemStatusBanners({
  storageHealth,
  audioHealth,
  coreHealth,
  onRetryAudio,
}: SystemStatusBannersProps): React.JSX.Element {
  return (
    <>
      {storageHealth !== 'healthy' && (
        <ErrorNotice
          persistent
          status="warning"
          title="Saving is taking longer than usual."
          description={storageHealth === 'stalled'
            ? 'Your work remains visible. New tasks will be available after local saving resumes.'
            : 'Your work remains visible while Exec waits for local storage.'}
        />
      )}
      {audioHealth?.state === 'unavailable' && coreHealth?.state === 'healthy' && (
        <ErrorNotice
          persistent
          status="warning"
          title="Voice is unavailable."
          description="You can continue using text while voice is unavailable."
          action={{ label: 'Try again', onClick: onRetryAudio,
            failureMessage: "Voice couldn't reconnect. You can continue using text and try again." }}
        />
      )}
    </>
  );
}
