import { beforeEach, expect, test, vi } from 'vitest';
import { resolveVoiceConversation } from '../voice-conversation-owner.js';
const ports = vi.hoisted(() => ({ open: vi.fn(), active: vi.fn(), archived: vi.fn() }));
vi.mock('../../../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: ports.open }));
vi.mock('../../../../../platform/tauri/projects/workspace.js', () => ({ loadWorkspace: ports.active, loadArchivedWorkspace: ports.archived }));
beforeEach(() => { vi.resetAllMocks(); ports.active.mockResolvedValue({ threads: [] }); ports.archived.mockResolvedValue({ threads: [] }); });

test('a native conversation owner resolves another project independently of current selection', async () => {
  const snapshot = { binding: { id: 'chat-b', threadId: 'project-b-worktree' } };
  const thread = { id: 'project-b-worktree', repositoryId: 'project-b' };
  ports.open.mockResolvedValue(snapshot);
  ports.active.mockResolvedValue({ threads: [{ id: 'project-a-worktree' }, thread] });
  expect(await resolveVoiceConversation('chat-b')).toEqual({ snapshot, thread });
  expect(ports.open).toHaveBeenCalledWith('chat-b');
});

test('archived project history resolves its original worktree without using visible tabs', async () => {
  const snapshot = { binding: { id: 'old-chat', threadId: 'old-worktree' }, readOnly: true };
  const thread = { id: 'old-worktree', state: 'archived' };
  ports.open.mockResolvedValue(snapshot); ports.archived.mockResolvedValue({ threads: [thread] });
  expect(await resolveVoiceConversation('old-chat')).toEqual({ snapshot, thread });
});

test('Personal chat resolution stays separate from project worktrees', async () => {
  const snapshot = { binding: { id: 'personal-chat', threadId: 'personal-scope' } };
  ports.open.mockResolvedValue(snapshot);
  expect(await resolveVoiceConversation('personal-chat')).toEqual({ snapshot, thread: null });
});

test('an unavailable native conversation never gains ownership from a workspace entry', async () => {
  ports.open.mockRejectedValue(new Error('unavailable'));
  await expect(resolveVoiceConversation('someone-elses-chat')).rejects.toThrow('unavailable');
  expect(ports.active).not.toHaveBeenCalled();
});
