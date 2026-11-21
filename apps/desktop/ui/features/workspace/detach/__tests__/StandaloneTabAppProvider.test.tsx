import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../../../platform/tauri/studio/popout.js', () => ({ studioPopoutReturn: vi.fn() }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: vi.fn(async () => () => undefined) }));
vi.mock('../../../../platform/tauri/files/content.js', () => ({ writeWorkspaceFile: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({ resumeHarnessSession: vi.fn() }));
vi.mock('../../../../components/standalone-window/StandaloneWindowFrame.js', () => ({
  StandaloneWindowFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../documents/hooks/useDocumentWriteRuntime.js', () => ({ useDocumentWriteRuntime: () => ({ saveMarkdownDocument: vi.fn() }) }));
vi.mock('../../../orchestration/api.js', () => ({ orchestrationListActive: vi.fn(async () => []) }));
vi.mock('../../../terminal/public.js', () => ({ captureTerminalHandoff: vi.fn(), adoptTerminalHandoff: vi.fn() }));
// What the terminal view does first: read its run from the orchestration context, which throws without a provider.
vi.mock('../../components/WorkspaceTabContentAdapter.js', async () => {
  const { useThreadRun } = await import('../../../orchestration/runtime/useOrchestration.js');
  return { WorkspaceTabContentAdapter: () => { useThreadRun('th'); return <div data-testid="terminal" />; } };
});

import { writeStash } from '../model.js';
import { StandaloneTabApp } from '../StandaloneTabApp.js';

const KEY = 'tab-bbbbbbbbbbbb';
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => act(async () => root.unmount()));

test('a terminal window provides the orchestration context its view reads, instead of failing the panel', async () => {
  writeStash(KEY, { tab: { id: 'x1', kind: 'terminal', title: 'sh', threadId: 'th', slotId: 'sl' } as never, worktreePath: '/w' });
  await act(async () => root.render(<StandaloneTabApp stashKey={KEY} />));
  expect(host.querySelector('[data-testid=terminal]')).not.toBeNull();
});
