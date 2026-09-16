import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { HarnessEventEnvelope } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type {
  HarnessPersistenceFailure,
  HarnessStorageHealthState,
} from '../../../entities/harness/model/lifecycle.js';
import { isBrowserPreview } from '../runtime.js';

export const onHarnessEvent = (handler: (event: HarnessEventEnvelope) => void): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<HarnessEventEnvelope>('harness:event', (event) => handler(event.payload));

export const onHarnessResynchronise = (handler: (conversationId: string) => void): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<string>('harness:resynchronise', (event) => handler(event.payload));

export const onHarnessPersistenceFailure = (
  handler: (failure: HarnessPersistenceFailure) => void,
): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<HarnessPersistenceFailure>('harness:persistence-failure', (event) => handler(event.payload));

export const onHarnessStorageHealth = (
  handler: (state: HarnessStorageHealthState) => void,
): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<{ state: HarnessStorageHealthState }>('harness:storage-health', (event) => handler(event.payload.state));
