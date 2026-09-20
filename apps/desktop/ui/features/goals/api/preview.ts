import type { ServiceError } from '../../../platform/tauri/operations.js';

export const planCloudUnavailable = (): Promise<never> =>
  Promise.reject({
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  } satisfies ServiceError);
