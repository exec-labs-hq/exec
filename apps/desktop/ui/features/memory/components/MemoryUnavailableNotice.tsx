import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';

import { restartCoreService } from '../api.js';
import type { MemoryApiStatus } from '../model/contracts.js';

/** Recovery copy shown only when the native memory service cannot respond. */
export function MemoryUnavailableNotice({ status }: { status: MemoryApiStatus }): React.JSX.Element | null {
  if (status !== 'error') return null;
  return (
    <Banner
      status="error"
      title="Memory is unavailable"
      description="Exec couldn’t load saved context. Try again."
      container="section"
      endContent={<Button label="Try again" size="sm" variant="secondary" clickAction={restartCoreService} />}
    />
  );
}
