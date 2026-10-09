import { expect, test, vi } from 'vitest';
import { EMPTY_TURN_ACTIVITY } from '../../../../features/conversations/transcript/agent-turn/public.js';
import { documentComposerStatus, visibleWorkspaceTabIds } from '../model/document-composer-status.js';
import type { DocumentAgent } from '../../../../features/workspace/public.js';
import type { MarkdownWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

const tab: MarkdownWorkspaceTab = { id: 'doc', kind: 'markdown', title: 'Essay.md', threadId: 'thread', path: null, metadata: null, content: '', savedContent: '' };
const request = { tabId: 'doc', instruction: 'Write an essay', harnessId: 'codex', agentLabel: 'Codex', modelId: 'gpt-6.1-sol' };
const agent = (): DocumentAgent => ({
  state: { run: null, notice: null, results: {} },
  start: vi.fn(), stop: vi.fn(), reclaim: vi.fn(() => null), respond: vi.fn(), dismissNotice: vi.fn(), settleForThreads: vi.fn(),
});
const options = (current: DocumentAgent) => ({ agent: current, tabs: [tab], threadId: 'thread', targetTabId: null, visibleTabIds: new Set<string>(), onOpen: vi.fn(), onOpenAgentSettings: vi.fn(), onRestorePrompt: vi.fn() });

test('operation progress follows the active worktree even when the document is not the send target', () => {
  const current = agent();
  current.state.run = { tabId: 'doc', threadId: 'thread', documentTitle: tab.title, modelId: request.modelId, phase: 'saving', agentLabel: 'Codex', startedAt: 100, activities: EMPTY_TURN_ACTIVITY, decisions: [], recovery: null };
  const input = options(current);
  expect(documentComposerStatus(input)?.label).toBe('Saving document');
  // Stopping belongs to the prompt box, never to the operation status.
  expect(documentComposerStatus(input)?.actions.map((action) => action.label)).not.toContain('Stop');
  expect(documentComposerStatus({ ...input, threadId: 'another-thread' })).toBeNull();
});

test('an unchanged file is neutral and retryable; only a changed document shows Completed', () => {
  const current = agent();
  current.state.results = { doc: { tabId: 'doc', threadId: 'thread', documentTitle: tab.title, completedAt: 100, status: 'unchanged', message: 'The document is unchanged.', activities: EMPTY_TURN_ACTIVITY, request } };
  const status = documentComposerStatus(options(current))!;
  expect(status.label).toBe('No changes');
  expect(status.state).not.toBe('completed');
  vi.mocked(current.reclaim).mockReturnValueOnce(request);
  const restore = vi.fn();
  documentComposerStatus({ ...options(current), onRestorePrompt: restore })!.actions.find((action) => action.label === 'Try again')!.onClick();
  expect(current.reclaim).toHaveBeenCalledWith('doc');
  expect(current.start).not.toHaveBeenCalled();
  expect(restore).toHaveBeenCalledWith('Write an essay');
  current.state.results = { doc: { ...current.state.results.doc!, status: 'completed' } };
  expect(documentComposerStatus(options(current))?.label).toBe('Completed');
  expect(documentComposerStatus({ ...options(current), tabs: [] })).toBeNull();
});

test('settlement and blocked recovery never offer a decision for a session being closed', () => {
  const current = agent();
  current.state.run = { tabId: 'doc', threadId: 'thread', documentTitle: tab.title, modelId: request.modelId, phase: 'waiting', agentLabel: 'Codex', startedAt: 100, activities: EMPTY_TURN_ACTIVITY, decisions: [{ kind: 'question', nativeRequestId: 'question', prompt: 'Continue?' }], recovery: null };
  expect(documentComposerStatus(options(current))?.decision?.nativeRequestId).toBe('question');
  current.state.run.phase = 'settling';
  expect(documentComposerStatus(options(current))?.decision).toBeNull();
  current.state.run.phase = 'blocked';
  expect(documentComposerStatus(options(current))?.decision).toBeNull();
});


test('the document already in view has no Open document action; another tab still can open it', () => {
  const current = agent();
  current.state.run = { tabId: 'doc', threadId: 'thread', documentTitle: tab.title, modelId: request.modelId, phase: 'running', agentLabel: 'Codex', startedAt: 100, activities: EMPTY_TURN_ACTIVITY, decisions: [], recovery: null };
  const input = { ...options(current), visibleTabIds: new Set(['doc']) };
  expect(documentComposerStatus(input)?.actions.map((action) => action.label)).not.toContain('Open document');
  current.state.results = { doc: { tabId: 'doc', threadId: 'thread', documentTitle: tab.title, completedAt: 100, status: 'completed', message: 'Created this document.', activities: EMPTY_TURN_ACTIVITY, request } };
  current.state.run = null;
  expect(documentComposerStatus(input)?.actions.map((action) => action.label)).not.toContain('Open document');
  expect(documentComposerStatus({ ...input, visibleTabIds: new Set(['chat']) })?.actions.map((action) => action.label)).toContain('Open document');
});

test('a document in the unfocused split pane counts as visible', () => {
  const pane = (id: string) => ({ id });
  const split = { hasWorkspaceSplit: true, primaryWorkspaceTab: pane('chat'), splitWorkspaceTab: pane('doc'), activeId: 'chat' };
  expect([...visibleWorkspaceTabIds(split)]).toEqual(['chat', 'doc']);
  expect([...visibleWorkspaceTabIds({ ...split, hasWorkspaceSplit: false })]).toEqual(['chat']);
  expect([...visibleWorkspaceTabIds({ ...split, hasWorkspaceSplit: false, activeId: null })]).toEqual([]);
});

test('follow-up actions carry a kind, and a failed result names the agent', () => {
  const current = agent();
  current.state.results = { doc: { tabId: 'doc', threadId: 'thread', documentTitle: tab.title, completedAt: 100, status: 'failed', message: 'Sign in first.', activities: EMPTY_TURN_ACTIVITY, request } };
  const status = documentComposerStatus(options(current))!;
  expect(status).toMatchObject({ label: 'Codex could not finish', state: 'failed', detail: 'Sign in first.' });
  expect(status.actions.map((action) => action.kind)).toEqual(['open', 'retry', 'settings', 'close']);
  status.actions[1]!.onClick();
  expect(current.reclaim).toHaveBeenCalledWith('doc');
});
