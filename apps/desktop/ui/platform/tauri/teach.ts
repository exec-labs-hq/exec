import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/**
 * Console only. Let the agent in this conversation look at the screen for the spoken request that was
 * just delivered to it. The shell checks the conversation exists for the signed-in account.
 */
export function teachBegin(conversationId: string, leaseId: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_begin', { conversation_id: conversationId, lease_id: leaseId });
}

/** Console only. The spoken request is over: release `leaseId` on `conversationId`. */
export function teachEnd(conversationId: string, leaseId: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_end', { conversation_id: conversationId, lease_id: leaseId });
}
