import { act } from 'react';
import { expect, test, vi } from 'vitest';
import type { MarkdownWorkspaceTab } from '../../../../../../entities/workspace-tab/model/types.js';
import { draft, live, metadata, mount, saved, start } from './document-agent-harness.js';
import { native } from './document-agent-native-mocks.js';

vi.mock('../../../../../../platform/tauri/files/content.js', async () => (await import('./document-agent-native-mocks.js')).contentModule());
vi.mock('../../../../../../platform/tauri/harness/documents.js', async () => (await import('./document-agent-native-mocks.js')).documentsModule());
vi.mock('../../../../../../platform/tauri/harness/events.js', async () => (await import('./document-agent-native-mocks.js')).eventsModule());

test('the first prompt on a new draft starts the selected agent after a successful save', async () => {
  await mount(draft);
  await start();
  expect(native.createFile).toHaveBeenCalledWith('thread', 'untitled.md', '');
  expect((live.tabs.tabs[0] as MarkdownWorkspaceTab).path).toBe(metadata.path);
  expect(native.createSession).toHaveBeenCalledWith('thread', 'codex', 'selected-model');

});

const nameTaken = { code: 'name_taken', message: 'x', retryable: false };

test('a draft whose name already exists on disk is saved under the next free name and the agent still starts', async () => {
  await mount(draft);
  native.createFile.mockReset();
  native.createFile.mockRejectedValueOnce(nameTaken)
    .mockResolvedValueOnce({ ...metadata, name: 'untitled-2.md', path: '/worktree/untitled-2.md' });
  await start();
  expect(native.createFile.mock.calls.map((call) => call[1])).toEqual(['untitled.md', 'untitled-2.md']);
  expect(live.tabs.tabs[0]).toMatchObject({ title: 'untitled-2.md', path: '/worktree/untitled-2.md' });
  expect(native.createSession).toHaveBeenCalledWith('thread', 'codex', 'selected-model');
});

test('a restored tab that has not loaded yet is read from its file, never re-created as a new draft', async () => {
  await mount({ ...saved, metadata: null });
  live.disk = '# Existing\n\nKept.';
  await start();
  expect(native.createFile).not.toHaveBeenCalled();
  expect(live.tabs.tabs[0]).toMatchObject({ path: metadata.path, content: live.disk, savedContent: live.disk });
  expect(native.createSession).toHaveBeenCalledWith('thread', 'codex', 'selected-model');
});

test('when no free name can be found the run stops with a reason the person can act on', async () => {
  await mount(draft);
  native.createFile.mockReset();
  native.createFile.mockRejectedValue(nameTaken);
  await start();
  const result = live.runtime.documentAgent.state.results.doc!;
  expect(result.status).toBe('failed');
  expect(result.message).toBe('A file with this name already exists. Rename the document and try again.');
  expect(native.createSession).not.toHaveBeenCalled();
});

test('a manual save keeps refusing a taken name instead of silently choosing another', async () => {
  await mount(draft);
  native.createFile.mockReset();
  native.createFile.mockRejectedValue(nameTaken);
  await expect(act(async () => { await live.runtime.saveMarkdownDocument('doc', 'untitled.md'); })).rejects.toBe(nameTaken);
  expect(native.createFile).toHaveBeenCalledOnce();
});

test('a prompt queued behind the first manual save uses that file, without creating a second one', async () => {
  await mount(draft);
  await act(async () => {
    const saving = live.runtime.saveMarkdownDocument('doc', 'untitled.md');
    live.runtime.documentAgent.start({ tabId: 'doc', instruction: 'Write an essay', harnessId: 'codex', modelId: 'selected-model', agentLabel: 'Codex' });
    await saving;
  });
  expect(native.createFile).toHaveBeenCalledOnce();
  expect(native.createSession).toHaveBeenCalledWith('thread', 'codex', 'selected-model');
});

test('a prompt queued behind a rename preserves the name chosen by the person', async () => {
  await mount(saved);
  native.renameFile.mockImplementation(async (_thread, _path, title) => ({ ...metadata, name: title, path: `/worktree/${title}` }));
  await act(async () => {
    const saving = live.runtime.saveMarkdownDocument('doc', 'Essay.md');
    live.runtime.documentAgent.start({ tabId: 'doc', instruction: 'Write an essay', harnessId: 'codex', modelId: 'selected-model', agentLabel: 'Codex' });
    await saving;
  });
  expect(native.renameFile).toHaveBeenCalledOnce();
  expect((live.tabs.tabs[0] as MarkdownWorkspaceTab).title).toBe('Essay.md');
  expect(native.send).toHaveBeenCalledWith('thread', 'document-session', expect.stringContaining('/worktree/Essay.md'), null);
});
