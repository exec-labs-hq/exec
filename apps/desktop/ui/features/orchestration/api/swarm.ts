import { invokeFinite } from '../../../platform/tauri/client.js';

/** Whether a chat has switched Swarm on. A chat starts with it off. */
export const orchestrationGetSwarm = (conversationId: string): Promise<{ enabled: boolean }> =>
  invokeFinite('orchestration_get_swarm', { conversation_id: conversationId });

/** Switch Swarm on or off for a chat. Takes effect on the agent's very next delegation. */
export const orchestrationSetSwarm = (
  conversationId: string,
  enabled: boolean,
): Promise<{ enabled: boolean }> =>
  invokeFinite('orchestration_set_swarm', { conversation_id: conversationId, enabled });
