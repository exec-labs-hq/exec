import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { CanvasAgent, CanvasAgentPhase, CanvasAgentResult, CanvasAgentRun } from '../../../../features/studio/public.js';
import { EMPTY_TURN_ACTIVITY } from '../../../../features/conversations/transcript/agent-turn/public.js';
import { ComposerOperationStrip } from '../../../../features/conversations/composer/components/ComposerOperationStrip.js';
import { canvasComposerStatus } from '../model/canvas-composer-status.js';

const tab: CanvasWorkspaceTab = { id: 'canvas-a', kind: 'canvas', threadId: 'thread-a', projectId: 'cp_00000000-0000-4000-8000-000000000001', slug: 'canvas-a', title: 'Sunrise', pageId: null };
const request = { projectId: tab.projectId, tabId: tab.id, threadId: tab.threadId, instruction: 'Two sunrise options', harnessId: 'codex', modelId: 'default', agentLabel: 'Codex', imageModel: 'actual-image-model', selection: [] };
const agent = (): CanvasAgent => ({
  state: { run: null, results: {}, notice: null },
  start: vi.fn(), stop: vi.fn(), respond: vi.fn(), undoRun: vi.fn(async () => {}), reclaim: vi.fn(() => null), dismissNotice: vi.fn(),
  settleForThreads: vi.fn(async () => true), settleForTab: vi.fn(async () => true),
});
const run = (phase: CanvasAgentPhase): CanvasAgentRun => ({
  runId: 'run-a', projectId: tab.projectId, tabId: tab.id, threadId: tab.threadId, title: tab.title,
  phase, activities: EMPTY_TURN_ACTIVITY, decisions: [], generation: null, startedAt: 10, recovery: null,
});
const result = (status: CanvasAgentResult['status'] = 'completed'): CanvasAgentResult => ({
  runId: 'run-a', projectId: tab.projectId, tabId: tab.id, status, undone: false,
  summary: { created: 2, updated: 0, deleted: 0, images: [] }, activities: EMPTY_TURN_ACTIVITY, message: null, completedAt: 20, request,
});
const options = (current: CanvasAgent) => ({
  agent: current, tabs: [tab], threadId: tab.threadId, targetTabId: null as string | null,
  visibleTabIds: new Set<string>(), onOpen: vi.fn(), onOpenAgentSettings: vi.fn(), onRestorePrompt: vi.fn(),
});

test.each([
  ['starting', 'Starting agent'], ['reading', 'Reading canvas'], ['designing', 'Designing'],
  ['generating', 'Generating images'], ['placing', 'Placing on canvas'],
  ['waiting', 'Needs your answer'], ['settling', 'Finishing'], ['blocked', 'Needs attention'],
] as const)('phase %s keeps its exact label and follows its worktree', (phase, label) => {
  const current = agent(); current.state.run = run(phase);
  const input = options(current);
  expect(canvasComposerStatus(input)).toMatchObject({ label, summaryMode: 'phase', progressLabel: 'Canvas progress', state: phase === 'blocked' ? 'failed' : 'working' });
  expect(canvasComposerStatus({ ...input, threadId: 'other-thread' })).toBeNull();
});

test('generation uses actual counts and model; questions disappear while finishing or blocked', () => {
  const current = agent(); current.state.run = { ...run('generating'), generation: { done: 1, total: 2, model: 'Actual model' } };
  expect(canvasComposerStatus(options(current))?.label).toBe('Generating images · 1 of 2 · Actual model');
  current.state.run.decisions = [{ kind: 'question', nativeRequestId: 'q', prompt: 'Fill or place beside?' }];
  current.state.run.phase = 'waiting';
  expect(canvasComposerStatus(options(current))?.decision?.nativeRequestId).toBe('q');
  for (const phase of ['settling', 'blocked'] as const) {
    current.state.run.phase = phase;
    expect(canvasComposerStatus(options(current))?.decision).toBeNull();
  }
});

test('results require exact tab, project and worktree; target selection never falls back to another result', () => {
  const current = agent(); const first = result(); current.state.results = { [tab.id]: first };
  const input = options(current);
  expect(canvasComposerStatus(input)?.label).toBe('Completed');
  expect(canvasComposerStatus({ ...input, tabs: [] })).toBeNull();
  expect(canvasComposerStatus({ ...input, targetTabId: 'missing-target' })).toBeNull();
  for (const stale of [{ ...first, projectId: 'different-project' }, { ...first, tabId: 'different-tab' }, { ...first, request: { ...request, threadId: 'different-thread' } }]) {
    current.state.results = { [tab.id]: stale };
    expect(canvasComposerStatus(input)).toBeNull();
  }
  const second = { ...tab, id: 'canvas-b', projectId: 'cp_00000000-0000-4000-8000-000000000002', title: 'Latest' };
  current.state.results = { [tab.id]: first, [second.id]: { ...first, tabId: second.id, projectId: second.projectId, completedAt: 21 } };
  expect(canvasComposerStatus({ ...input, tabs: [tab, second] })?.documentTitle).toBe('Latest');
  expect(canvasComposerStatus({ ...input, tabs: [tab, second], targetTabId: tab.id })?.documentTitle).toBe(tab.title);
});

test.each([
  ['completed', 'Completed', 'completed'], ['failed', 'Codex could not finish', 'failed'],
  ['stopped', 'Stopped', 'stopped'], ['unchanged', 'No changes', 'stopped'],
] as const)('terminal %s maps actions without starting work or changing person history', async (outcome, label, state) => {
  const current = agent(); current.state.results = { [tab.id]: result(outcome) };
  const input = options(current); const status = canvasComposerStatus(input)!;
  expect(status).toMatchObject({ label, state });
  status.actions.find((action) => action.kind === 'undo')!.onClick();
  await Promise.resolve();
  expect(current.undoRun).toHaveBeenCalledExactlyOnceWith(tab.projectId, 'run-a');
  vi.mocked(current.reclaim).mockReturnValueOnce(request);
  status.actions.find((action) => action.kind === 'retry')!.onClick();
  expect(input.onRestorePrompt).toHaveBeenCalledWith(request.instruction);
  expect(current.start).not.toHaveBeenCalled();
  expect(status.actions.some((action) => action.kind === 'settings')).toBe(outcome === 'failed');
});

test('visible split panes suppress Show; no changes has no Undo; undone has Close only', () => {
  const current = agent(); const empty = { ...result('unchanged'), summary: { created: 0, updated: 0, deleted: 0, images: [] } };
  current.state.results = { [tab.id]: empty };
  expect(canvasComposerStatus({ ...options(current), visibleTabIds: new Set(['chat', tab.id]) })?.actions.map((action) => action.kind)).toEqual(['retry', 'close']);
  current.state.results = { [tab.id]: { ...result('failed'), undone: true, message: 'Old failure' } };
  const status = canvasComposerStatus(options(current))!;
  expect(status).toMatchObject({ label: 'Run undone', state: 'stopped', detail: null, thumbnails: [] });
  expect(status.actions.map((action) => action.kind)).toEqual(['close']);
});

test('only the exact result notice is shown; an active run withholds result mutation actions', () => {
  const current = agent(); current.state.results = { [tab.id]: { ...result(), message: 'Original' } };
  current.state.notice = { tabId: 'other-tab', projectId: tab.projectId, threadId: tab.threadId, message: 'Unrelated' };
  expect(canvasComposerStatus(options(current))?.detail).toBe('Original');
  current.state.notice.tabId = tab.id;
  expect(canvasComposerStatus(options(current))?.detail).toBe('Unrelated');
  current.state.run = { ...run('designing'), tabId: 'another-canvas' };
  expect(canvasComposerStatus(options(current))?.actions.map((action) => action.kind)).toEqual(['open']);
});

test('the real strip keeps Canvas phase over vendor text, preserves the activity drawer, and renders bounded local previews and Undo', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const current = agent(); current.state.run = { ...run('designing'), activities: { omitted: 0, evicted: [], items: [{ id: 'tool', label: 'Vendor title with no tool identity', status: 'working' }] } };
  const input = options(current); const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ComposerOperationStrip status={canvasComposerStatus(input)} />));
    expect(host.querySelector('[aria-label="Canvas progress"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Designing');
    expect(host.querySelector('ul')?.textContent).toContain('Vendor title with no tool identity');
    const hashes = ['a', 'b', 'c', 'd'].map((letter) => `${letter.repeat(40)}.png`);
    current.state.run = null; current.state.results = { [tab.id]: { ...result(), summary: { created: 4, updated: 0, deleted: 0, images: ['https://example.test/image', 'e'.repeat(40), ...hashes] } } };
    await act(async () => root.render(<ComposerOperationStrip status={canvasComposerStatus(input)} />));
    const previews = [...host.querySelectorAll('img')];
    expect(previews.map((img) => img.getAttribute('src'))).toEqual(hashes.slice(0, 3).map((hash) => `exec-studio://${tab.projectId}/${hash}`));
    expect(previews.every((img) => img.classList.contains('rounded-sm'))).toBe(true);
    const undo = host.querySelector<HTMLButtonElement>('button[aria-label="Undo run"]')!;
    expect(undo.querySelector('svg.lucide-undo-2')).not.toBeNull();
    await act(async () => undo.click());
    expect(current.undoRun).toHaveBeenCalledExactlyOnceWith(tab.projectId, 'run-a');
  } finally { await act(async () => root.unmount()); host.remove(); }
});


test('a create failure without a run id remains visible and restores only its original draft', () => {
  const current = agent();
  current.state.notice = { tabId: tab.id, projectId: tab.projectId, threadId: tab.threadId, message: 'Canvas agent could not start. Try again.' };
  const input = options(current);
  const status = canvasComposerStatus(input);
  expect(status).not.toBeNull();
  expect(status).toMatchObject({ state: 'failed', label: 'Could not start', detail: current.state.notice.message });
  expect(status?.actions.some(action => action.kind === 'undo')).toBe(false);
  vi.mocked(current.reclaim).mockReturnValueOnce(request);
  status?.actions.find(action => action.kind === 'retry')?.onClick();
  expect(input.onRestorePrompt).toHaveBeenCalledExactlyOnceWith(request.instruction);
  expect(current.start).not.toHaveBeenCalled();
});

test.each([
  { tabId: 'other-tab', projectId: tab.projectId, threadId: tab.threadId },
  { tabId: tab.id, projectId: 'other-project', threadId: tab.threadId },
  { tabId: tab.id, projectId: tab.projectId, threadId: 'other-thread' },
])('a start failure cannot appear for a different Canvas identity: %j', identity => {
  const current = agent();
  current.state.notice = { ...identity, message: 'Private failure' };
  expect(canvasComposerStatus(options(current))).toBeNull();
});

test('a foreign project notice cannot replace an existing result message', () => {
  const current = agent();
  current.state.results = { [tab.id]: { ...result('failed'), message: 'Original failure' } };
  current.state.notice = { tabId: tab.id, projectId: 'other-project', threadId: tab.threadId, message: 'Foreign failure' };
  expect(canvasComposerStatus(options(current))?.detail).toBe('Original failure');
});

test('an image entry without an extension counts as a change but renders no thumbnail', () => {
  const current = agent();
  current.state.results = { [tab.id]: { ...result(), summary: { created: 0, updated: 0, deleted: 0, images: ['a'.repeat(40)] } } };
  const status = canvasComposerStatus(options(current))!;
  expect(status.thumbnails).toEqual([]);
  expect(status.actions.some((action) => action.kind === 'undo')).toBe(true);
});

test('a run in another worktree still withholds result mutation actions because one owner serves every worktree', () => {
  const current = agent(); current.state.results = { [tab.id]: result() };
  current.state.run = { ...run('designing'), threadId: 'other-thread', tabId: 'elsewhere' };
  expect(canvasComposerStatus(options(current))?.actions.map((action) => action.kind)).toEqual(['open']);
});
