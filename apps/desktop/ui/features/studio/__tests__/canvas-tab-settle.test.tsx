import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useCanvasTabSettle } from '../agent/runtime/useCanvasTabSettle.js';
import { StudioWorkspaceContext, type StudioWorkspaceOwner } from '../runtime/workspace-context.js';

const tab: CanvasWorkspaceTab = { id: 'canvas-a', kind: 'canvas', threadId: 't', projectId: 'cp_1', slug: 'a', title: 'A', pageId: null };

async function settleWith(lookup: (tab: CanvasWorkspaceTab) => unknown): Promise<() => Promise<void>> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let settle!: (tab: CanvasWorkspaceTab) => Promise<void>;
  function Probe(): ReactNode { settle = useCanvasTabSettle(); return null; }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(
    <StudioWorkspaceContext.Provider value={{ lookup } as unknown as StudioWorkspaceOwner}><Probe /></StudioWorkspaceContext.Provider>));
  return () => settle(tab);
}

test('settles the exact live session of the tab before the agent reads', async () => {
  const session = { settle: vi.fn(async () => undefined) };
  const lookup = vi.fn(() => session);
  await (await settleWith(lookup))();
  expect(lookup).toHaveBeenCalledExactlyOnceWith(tab);
  expect(session.settle).toHaveBeenCalledOnce();
});

test('a tab with no live session has no unadmitted local edits', async () => {
  await expect((await settleWith(() => null))()).resolves.toBeUndefined();
});

test('a settle that cannot prove admission rejects so the agent never starts', async () => {
  const session = { settle: vi.fn(async () => { throw new Error('unsafe'); }) };
  await expect((await settleWith(() => session))()).rejects.toThrow('unsafe');
});
