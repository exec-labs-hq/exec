import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { TurnResourcesPort } from '../../../../features/conversations/public.js';
import { useTurnResourcesPort } from '../render/useTurnResourcesPort.js';

const native = vi.hoisted(() => ({ planBoardList: vi.fn(), studioProjectList: vi.fn(),
  on: vi.fn<(event: string, callback: (payload: { threadId: string }) => void) => Promise<() => void>>(),
}));
vi.mock('../../../../features/plans/public.js', () => ({ planBoardList: native.planBoardList }));
vi.mock('../../../../platform/tauri/studio/projects.js', () => ({ studioProjectList: native.studioProjectList }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: native.on }));

test('chat cards open only the plan owned by this thread and the Editor resource in its own scope', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const navigate = vi.fn();
  const openCanvasTab = vi.fn(async () => 'editor-tab');
  const unlisten = vi.fn();
  native.on.mockResolvedValue(unlisten);
  const mounted: { port: TurnResourcesPort | null } = { port: null };
  function Harness() {
    mounted.port = useTurnResourcesPort('thread_1', 'repo_1', navigate, openCanvasTab);
    return null;
  }

  const title = 'Launch film';
  const owned = { id: 'EXE-1', folder: 'EXE-1-own', title, threadId: 'thread_1', lane: 'planned', invalidReason: null };
  native.planBoardList.mockResolvedValue({ items: [
    { ...owned, folder: 'EXE-1-other', threadId: 'thread_2' },
    owned,
  ] });
  native.studioProjectList.mockResolvedValue({ projects: [
    { projectId: 'cp_123', slug: 'own-video', title, surface: 'editor', missing: false },
    { projectId: 'cp_456', slug: 'other', title, missing: false },
  ] });

  try {
    await act(async () => root.render(<Harness />));
    const current = mounted.port!;
    const plan = await current.resolvePlan('EXE-1');
    expect(native.planBoardList).toHaveBeenCalledWith('repo_1');
    expect(plan).toEqual({ id: owned.id, folder: owned.folder, title });
    expect(await current.resolvePlan('EXE-2')).toBeNull();
    current.openPlan(plan!);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('plans:repo_1:EXE-1-own');

    const [[video], same] = await Promise.all([
      current.resolveEditors(['cp_123', 'cp_456']),
      current.resolveEditors(['cp_123']),
    ]);
    expect(native.studioProjectList.mock.calls).toEqual([
      [{ thread_id: 'thread_1' }],
      [{ thread_id: 'thread_1', draft: true }],
    ]);
    expect(video).toEqual({ projectId: 'cp_123', slug: 'own-video', title, draft: false });
    expect(same).toEqual([video]);
    const isCurrent = () => true;
    await current.openEditor(video!, isCurrent);
    expect(openCanvasTab).toHaveBeenCalledExactlyOnceWith('own-video', 'cp_123', isCurrent, false, 'editor');
    const refresh = vi.fn();
    const stop = current.subscribeEditors(refresh);
    const listener = native.on.mock.calls.find(([name]) => name === 'studio://catalog-changed')![1];
    listener({ threadId: 'thread_2' });
    expect(refresh).not.toHaveBeenCalled();
    listener({ threadId: 'thread_1' });
    expect(refresh).toHaveBeenCalledOnce();
    stop();
    listener({ threadId: 'thread_1' });
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
  expect(unlisten).toHaveBeenCalledOnce();
});
