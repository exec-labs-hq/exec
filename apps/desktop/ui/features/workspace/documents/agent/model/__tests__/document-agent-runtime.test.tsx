import { act } from 'react';
import { expect, test, vi } from 'vitest';
import type { MarkdownWorkspaceTab } from '../../../../../../entities/workspace-tab/model/types.js';
import type { HarnessEventEnvelope } from '../../../../../../../../../packages/core/src/harness-host/protocol.js';
import type { DocumentAgent } from '../contracts.js';
import { emit, live, metadata, mount, saved, start } from './document-agent-harness.js';
import { native } from './document-agent-native-mocks.js';

vi.mock('../../../../../../platform/tauri/files/content.js', async () => (await import('./document-agent-native-mocks.js')).contentModule());
vi.mock('../../../../../../platform/tauri/harness/documents.js', async () => (await import('./document-agent-native-mocks.js')).documentsModule());
vi.mock('../../../../../../platform/tauri/harness/events.js', async () => (await import('./document-agent-native-mocks.js')).eventsModule());

test('a stopped or failed operation retains tool activity and never fabricates successful outcomes', async () => {
  for (const stop of [false, true]) {
    await mount(saved);
    await start();
    await act(async () => emit({ kind: 'activity', itemId: 'read', label: 'Read document', status: 'started' }));
    await act(async () => {
      if (stop) live.runtime.documentAgent.stop();
      else emit({ kind: 'turn', status: 'failed' } as HarnessEventEnvelope['event']);
    });
    const result = live.runtime.documentAgent.state.results.doc!;
    expect(result.status).toBe(stop ? 'stopped' : 'failed');
    expect(result.activities.items).toMatchObject([{ id: 'read', label: 'Read document', status: stop ? 'cancelled' : 'unknown' }]);
  }
});

test('RCA control: a saved file starts the selected agent and adopts a completed file write', async () => {
  await mount(saved);
  native.send.mockImplementation(async () => {
    live.disk = '# AI agents\n\nAn essay written to the file.';
    emit({ kind: 'turn', status: 'completed' } as HarnessEventEnvelope['event']);
    return { op: 'acknowledged' };
  });
  await start();
  expect(native.createSession).toHaveBeenCalledWith('thread', 'codex', 'selected-model');
  expect(native.send).toHaveBeenCalledWith('thread', 'document-session', expect.stringContaining(metadata.path), null);
  expect((live.tabs.tabs[0] as MarkdownWorkspaceTab).content).toBe(live.disk);
  expect(live.runtime.documentAgent.state.notice?.message).toBe('Created “AI agents”.');
});

test('the final disk read replaces a streamed interim write even when the agent restores the baseline', async () => {
  await mount(saved);
  await start();
  vi.useFakeTimers();
  try {
    // The watcher is already installed with real timers, so restart it through a fresh run.
    await act(async () => live.runtime.documentAgent.stop());
    await start();
    live.disk = '# Interim content';
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect((live.tabs.tabs[0] as MarkdownWorkspaceTab).content).toBe(live.disk);
    live.disk = '';
    await act(async () => emit({ kind: 'turn', status: 'completed' } as HarnessEventEnvelope['event']));
    expect((live.tabs.tabs[0] as MarkdownWorkspaceTab).content).toBe('');
    expect(live.runtime.documentAgent.state.results.doc?.status).toBe('unchanged');
  } finally { vi.useRealTimers(); }
});

test('RCA: an essay returned as chat output is not inserted into the document', async () => {
  await mount(saved);
  native.send.mockImplementation(async () => {
    emit({ kind: 'message_completed', itemId: 'essay', text: 'AI agents plan and execute tasks.' } as HarnessEventEnvelope['event']);
    emit({ kind: 'turn', status: 'completed' } as HarnessEventEnvelope['event']);
    return { op: 'acknowledged' };
  });
  await start();
  expect((live.tabs.tabs[0] as MarkdownWorkspaceTab).content).toBe('');
  expect(live.runtime.documentAgent.state.notice?.message).toBe('The document is unchanged.');
});

test('a document permission request stays available until the user responds', async () => {
  await mount(saved);
  native.send.mockImplementation(async () => {
    emit({ kind: 'approval_request', nativeRequestId: 'permission', title: 'Edit document', summary: 'Write notes', options: [{ id: 'allow', label: 'Allow', allows: true }] } as HarnessEventEnvelope['event']);
    return { op: 'acknowledged' };
  });
  await start();
  expect(native.close).not.toHaveBeenCalled();
  expect(live.runtime.documentAgent.state.run?.phase).toBe('waiting');
  native.respond.mockImplementation(async () => {
    live.disk = '# AI agents\n\nApproved document.';
    emit({ kind: 'turn', status: 'completed' } as HarnessEventEnvelope['event']);
    return { op: 'acknowledged' };
  });
  await act(async () => live.runtime.documentAgent.respond('permission', { decision: 'allow', allow: true }));
  expect(native.respond).toHaveBeenCalledWith('thread', 'document-session', 'permission', { decision: 'allow', allow: true });
  expect(native.close).toHaveBeenCalledTimes(1);
  expect(live.runtime.documentAgent.state.results.doc?.status).toBe('completed');
  expect((live.tabs.tabs[0] as MarkdownWorkspaceTab).content).toBe(live.disk);
});

test('a failed document hands its prompt and model back and clears the result without starting a run', async () => {
  await mount(saved);
  native.send.mockImplementationOnce(async () => {
    emit({ kind: 'error', failure: { code: 'needs_sign_in', message: 'Token expired', retryable: true } });
    return { op: 'acknowledged' };
  });
  await start();
  expect(live.runtime.documentAgent.state.results.doc?.request.instruction).toBe('Write a brief essay about AI agents.');
  let taken: ReturnType<DocumentAgent['reclaim']> = null;
  await act(async () => { taken = live.runtime.documentAgent.reclaim('doc'); });
  expect(taken).toMatchObject({ instruction: 'Write a brief essay about AI agents.', harnessId: 'codex', modelId: 'selected-model' });
  expect(live.runtime.documentAgent.state.results.doc).toBeUndefined();
  expect(live.runtime.documentAgent.state.notice).toBeNull();
  expect(native.createSession).toHaveBeenCalledTimes(1);
  expect(live.runtime.documentAgent.reclaim('doc')).toBeNull();
});

test('an adapter sign-in error has an actionable reviewed explanation', async () => {
  await mount(saved);
  native.send.mockImplementation(async () => {
    emit({ kind: 'error', failure: { message: 'Provider token expired', code: 'needs_sign_in', retryable: false } } as HarnessEventEnvelope['event']);
    return { op: 'acknowledged' };
  });
  await start();
  expect(live.runtime.documentAgent.state.notice?.message).toBe('Sign in to this coding agent in Agent settings, then try again.');
});

test('tool revisions retain their order and terminal states through file verification and completion', async () => {
  await mount(saved);
  await start();
  const tool = (id: string, title: string, revision: number, normalizedStatus: 'working' | 'succeeded') => ({
    kind: 'item_upsert' as const, canonicalKey: `turn/one/item/${id}`, nativeItemId: id,
    revision, semanticType: 'tool.command', title, normalizedStatus, blocks: [],
  });
  await act(async () => {
    emit(tool('read', 'Ran cat untitled.md', 0, 'working'));
    emit(tool('read', 'Ran cat untitled.md', 1, 'succeeded'));
    emit(tool('write', 'Ran write-document', 0, 'working'));
    emit(tool('read', 'STALE', 0, 'working'));
    emit({ kind: 'item_upsert', canonicalKey: 'private', revision: 0, semanticType: 'assistant.reasoning', title: 'Hidden reasoning', normalizedStatus: 'working', blocks: [] });
    emit(tool('write', 'Ran write-document', 1, 'succeeded'));
    live.disk = '# AI agents\n\nA brief essay.';
    emit({ kind: 'turn', status: 'completed' } as HarnessEventEnvelope['event']);
  });
  const result = live.runtime.documentAgent.state.results.doc!;
  expect(result).toMatchObject({ status: 'completed', message: 'Created “AI agents”.',
    activities: { items: [
      { id: 'read', label: 'Ran cat untitled.md', status: 'succeeded' },
      { id: 'write', label: 'Ran write-document', status: 'succeeded' },
    ], omitted: 0, evicted: [] },
  });
});

const completeWith = (content: string) => native.send.mockImplementation(async () => {
  live.disk = content;
  emit({ kind: 'turn', status: 'completed' } as HarnessEventEnvelope['event']);
  return { op: 'acknowledged' };
});

test('an untitled document is renamed from the heading the agent wrote', async () => {
  await mount(saved);
  completeWith('# AI Agents at Work\n\nBody');
  await start();
  expect(native.renameFile).toHaveBeenCalledWith('thread', '/worktree/untitled.md', 'AI Agents at Work.md');
  expect(live.tabs.tabs[0]).toMatchObject({ title: 'AI Agents at Work.md', path: '/worktree/AI Agents at Work.md', content: '# AI Agents at Work\n\nBody' });
});

test('a failed rename never turns a finished document into a failure', async () => {
  await mount(saved);
  native.renameFile.mockRejectedValue(new Error('exists'));
  completeWith('# Essay');
  await start();
  expect(live.runtime.documentAgent.state.results.doc?.status).toBe('completed');
});

test('closing a blocked document retries stopping without releasing the live writer', async () => {
  await mount(saved);
  await start();
  native.close.mockRejectedValueOnce(new Error('still running'));
  await act(async () => live.runtime.documentAgent.stop());
  expect(live.runtime.documentAgent.state.run?.recovery?.kind).toBe('stop-failed');
  expect(live.runtime.documentAgent.state.results.doc).toBeUndefined();
  expect(live.tabs.tabs.some(tab => tab.id === 'doc')).toBe(true);
  await act(async () => live.runtime.documentAgent.stop());
  expect(native.close).toHaveBeenCalledTimes(2);
  expect(live.runtime.documentAgent.state.run).toBeNull();
  expect(live.runtime.documentAgent.state.results.doc?.status).toBe('stopped');
});

test('closing after a restore failure retries restoration without starting another agent', async () => {
  await mount(saved);
  await start();
  live.disk = '# Changed';
  native.restoreFile.mockRejectedValueOnce(new Error('disk unavailable'));
  await act(async () => live.runtime.documentAgent.stop());
  expect(live.runtime.documentAgent.state.run?.recovery?.kind).toBe('restore-failed');
  await act(async () => live.runtime.documentAgent.stop());
  expect(native.restoreFile).toHaveBeenCalledTimes(2);
  expect(native.createSession).toHaveBeenCalledTimes(1);
  expect(live.runtime.documentAgent.state.run).toBeNull();
  expect(live.disk).toBe(saved.content);
});
