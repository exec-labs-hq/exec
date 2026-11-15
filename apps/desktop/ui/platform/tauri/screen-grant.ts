import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/**
 * Console only. Let the agent in this conversation look at the screen for the spoken request that was
 * just delivered to it. The shell checks the conversation exists for the signed-in account.
 */
export function screenGrantBegin(conversationId: string, leaseId: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('screen_grant_begin', { conversation_id: conversationId, lease_id: leaseId });
}

/** Console only. The spoken request is over: release `leaseId` on `conversationId`. */
export function screenGrantEnd(conversationId: string, leaseId: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('screen_grant_end', { conversation_id: conversationId, lease_id: leaseId });
}
