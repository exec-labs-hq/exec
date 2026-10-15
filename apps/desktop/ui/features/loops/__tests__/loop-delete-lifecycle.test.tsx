import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useLoopsRootController } from '../hooks/useLoopsRootController.js';
import type { LoopView } from '../model/contracts.js';
import type { LoopsRoute } from '../model/route.js';

const ports = vi.hoisted(() => ({ archive: vi.fn(), refresh: vi.fn(async () => {}), confirm: vi.fn(async () => true) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../api.js', () => ({ loopArchive: ports.archive, loopCreate: vi.fn(), loopUpdate: vi.fn() }));
vi.mock('../hooks/useLoopsIndex.js', () => ({ useLoops: () => ({ loops: [], refresh: ports.refresh }) }));
vi.mock('../hooks/useLoopsRootDrafts.js', () => ({ useLoopsRootDrafts: () => ({ setDraft: vi.fn() }) }));
afterEach(() => vi.clearAllMocks());

async function mount() {
  const onNavigate = vi.fn();
  const onNavigateAfterLeaveConfirmed = vi.fn();
  let controller!: ReturnType<typeof useLoopsRootController>;
  let route: LoopsRoute = { kind: 'loop', loopId: 'loop-a' };
  const root = createRoot(document.createElement('div'));
  function Harness() {
    controller = useLoopsRootController({ route, projects: [],
      onNavigate, onOpenThread: vi.fn(), onConfirmLeave: ports.confirm, onNavigateAfterLeaveConfirmed });
    return null;
  }
  await act(async () => root.render(<Harness />));
  await act(async () => controller.setConfirmDelete({ id: 'loop-a', version: 1 } as LoopView));
  return { root, onNavigate, onNavigateAfterLeaveConfirmed, delete: () => controller.deleteConfirmed(),
    changeRoute: async (next: LoopsRoute) => { route = next; await act(async () => root.render(<Harness />)); } };
}

test('declining the leave guard keeps the loop intact', async () => {
  ports.confirm.mockResolvedValueOnce(false);
  const view = await mount();
  try {
    await act(async () => view.delete());
    expect(ports.archive).not.toHaveBeenCalled();
    expect(ports.refresh).not.toHaveBeenCalled();
    expect(view.onNavigateAfterLeaveConfirmed).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('deletion completion preserves another loop opened during the request', async () => {
  let finish!: () => void;
  ports.archive.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const view = await mount();
  try {
    await act(async () => view.delete());
    await view.changeRoute({ kind: 'loop', loopId: 'loop-b' });
    await act(async () => finish());
    expect(view.onNavigateAfterLeaveConfirmed).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});

test('deletion awaits leave confirmation and uses a single confirmed navigation', async () => {
  let allow!: (value: boolean) => void;
  ports.confirm.mockImplementationOnce(() => new Promise<boolean>(resolve => { allow = resolve; }));
  const view = await mount();
  try {
    await act(async () => view.delete());
    expect(ports.archive).not.toHaveBeenCalled();
    await act(async () => allow(true));
    expect(ports.archive).toHaveBeenCalledWith('loop-a', 1);
    expect(view.onNavigateAfterLeaveConfirmed).toHaveBeenCalledWith('loops');
    expect(view.onNavigate).not.toHaveBeenCalled();
  } finally { await act(async () => view.root.unmount()); }
});
