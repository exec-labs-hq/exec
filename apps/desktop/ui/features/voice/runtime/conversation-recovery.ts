import type { ServiceHealthPayload } from '../../../platform/tauri/event-contract.js';

/**
 * Runtime availability is authoritative over transport acceptance.
 *
 * A booting runtime is expected and must not receive session commands. A
 * rejection after readiness requires one health refresh before the UI decides
 * between global Exec recovery and a retry for this specific conversation.
 */
export const maySynchronizeConversation = (
  coreState: ServiceHealthPayload['state'] | undefined,
  hasSession: boolean,
  hasThread: boolean,
): boolean => coreState === 'healthy' && hasSession && hasThread;

export const conversationFailureDisposition = (
  health: readonly ServiceHealthPayload[],
): 'global_recovery' | 'scoped_retry' =>
  health.find((item) => item.service === 'core')?.state === 'healthy'
    ? 'scoped_retry'
    : 'global_recovery';
