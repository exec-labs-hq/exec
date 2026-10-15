import { expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { ComposerOperationStatus } from '../../../../features/conversations/public.js';
import type { CanvasAgent } from '../../../../features/studio/public.js';
import { selectOperationStatus } from '../model/canvas-composer-target.js';
import { settleCanvasForClose } from '../model/canvas-close.js';

const tab: CanvasWorkspaceTab = { id: 'canvas-a', kind: 'canvas', threadId: 'thread-a', projectId: 'cp_1', slug: 'a', title: 'Sunrise', pageId: null };
const agent = (run: unknown = null): CanvasAgent => ({
  state: { run: run as never, results: {}, notice: null },
  start: vi.fn(() => true), stop: vi.fn(), respond: vi.fn(), undoRun: vi.fn(async () => {}), reclaim: vi.fn(() => null),
  dismissNotice: vi.fn(), settleForThreads: vi.fn(async () => true), settleForTab: vi.fn(async () => true),
});
const status = (label: string): ComposerOperationStatus => ({
  documentTitle: 't', label, detail: null, state: 'working', activities: { items: [], omitted: 0, evicted: [] },
  actions: [], decision: null, onRespond: vi.fn(),
});
test.each([
  ['canvas running wins', { canvas: status('c'), document: status('d'), canvasRunning: true, documentRunning: false }, 'c'],
  ['document running wins', { canvas: status('c'), document: status('d'), canvasRunning: false, documentRunning: true }, 'd'],
  ['idle dock prefers document', { canvas: status('c'), document: status('d'), canvasRunning: false, documentRunning: false }, 'd'],
  ['idle dock falls back to canvas', { canvas: status('c'), document: null, canvasRunning: false, documentRunning: false }, 'c'],
  ['falls back to the other when one is absent', { canvas: null, document: status('d'), canvasRunning: false, documentRunning: false }, 'd'],
  ['a running agent without a status in this worktree defers to the other', { canvas: null, document: status('d'), canvasRunning: true, documentRunning: false }, 'd'],
])('operation status: %s', (_name, args, label) => {
  expect(selectOperationStatus(args)?.label).toBe(label);
});
test('operation status is null when neither exists', () => {
  expect(selectOperationStatus({ canvas: null, document: null, canvasRunning: false, documentRunning: false })).toBeNull();
});

test('closing a tab with no run proceeds without asking', async () => {
  const confirm = vi.fn(() => true); const current = agent();
  expect(await settleCanvasForClose({ agent: current, tab, confirm })).toBe('proceed');
  expect(confirm).not.toHaveBeenCalled(); expect(current.settleForTab).not.toHaveBeenCalled();
  const other = agent({ tabId: 'elsewhere' });
  expect(await settleCanvasForClose({ agent: other, tab, confirm })).toBe('proceed');
  expect(confirm).not.toHaveBeenCalled();
});

test('closing the running tab asks, then stops before closing', async () => {
  const current = agent({ tabId: 'canvas-a' }); const confirm = vi.fn(() => true);
  expect(await settleCanvasForClose({ agent: current, tab, confirm })).toBe('proceed');
  expect(confirm).toHaveBeenCalledExactlyOnceWith('An agent is still working on Sunrise. Stop it and close?');
  expect(current.settleForTab).toHaveBeenCalledExactlyOnceWith('canvas-a');
});

test('declining leaves the run and the tab alone; an unconfirmed stop keeps the tab open', async () => {
  const current = agent({ tabId: 'canvas-a' });
  expect(await settleCanvasForClose({ agent: current, tab, confirm: () => false })).toBe('cancelled');
  expect(current.settleForTab).not.toHaveBeenCalled();
  vi.mocked(current.settleForTab).mockResolvedValue(false);
  expect(await settleCanvasForClose({ agent: current, tab, confirm: () => true })).toBe('stuck');
  vi.mocked(current.settleForTab).mockRejectedValue(new Error('x'));
  expect(await settleCanvasForClose({ agent: current, tab, confirm: () => true })).toBe('stuck');
});
