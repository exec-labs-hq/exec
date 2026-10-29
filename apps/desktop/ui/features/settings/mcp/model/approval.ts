import type { McpClientApproval } from '../../../../platform/tauri/mcp-clients.js';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';

export const emptyMcpApproval = (): McpClientApproval => ({
  label: '', projectId: '', threadId: '', toolsets: [], allowWrite: false,
  allowExternal: false, allowPersonalMemory: false, expiresInDays: 30,
});

/** The renderer offers only explicit choices. Native admission rechecks every value. */
export function canApproveMcpClient(approval: McpClientApproval, threads: readonly Thread[]): boolean {
  return approval.label.trim().length > 0 && approval.label.trim().length <= 80
    && approval.toolsets.length > 0 && approval.expiresInDays >= 1 && approval.expiresInDays <= 30
    && threads.some((thread) => thread.id === approval.threadId
      && thread.repositoryId === approval.projectId && thread.state === 'active');
}
