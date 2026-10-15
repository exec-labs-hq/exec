import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { CanvasTabCommands } from '../model/contracts.js';
import { useCanvasTabCommands } from '../runtime/useCanvasTabCommands.js';

const owner = vi.hoisted(() => ({ lifetimeKey: 'account/thread',
  registerRetirement: vi.fn(() => () => {}), renameTab: vi.fn(), closeTab: vi.fn(),
  settleForThreads: vi.fn(), askDraftClose: vi.fn(), publishNamed: vi.fn(), keepDraft: vi.fn(), discardDraft: vi.fn(),
}));
vi.mock('../runtime/workspace-context.js', () => ({ useStudioWorkspace: () => owner }));
vi.mock('../runtime/useCanvasPopoutHost.js', () => ({ useCanvasPopoutHost: () => ({
  popOutCanvasTab: vi.fn(), returnCanvasTab: vi.fn(),
}) }));

let commands: CanvasTabCommands;
let root: Root;
let host: HTMLDivElement;
function Harness({ threadId = 'thread' }: { threadId?: string }) {
  const tabs = useRef<WorkspaceTabsState>({ tabs: [], activeId: '' });
  commands = useCanvasTabCommands({ activeThreadId: threadId, workspaceTabsRef: tabs,
    setWorkspaceTabs: vi.fn(), setRouteDirect: vi.fn(), setWorkspaceRailVisibility: vi.fn(),
    setWorkspaceSplit: vi.fn(), pinCanvas: vi.fn(), releaseCanvasPin: vi.fn(), onError: vi.fn() });
  return null;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  owner.lifetimeKey = 'account/thread';
  owner.askDraftClose.mockReset(); owner.publishNamed.mockReset(); owner.keepDraft.mockReset(); owner.discardDraft.mockReset();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('double close shares the pending prompt and another target cancels without asking', async () => {
  const choice = deferred<'cancel'>();
  owner.askDraftClose.mockReturnValue(choice.promise);
  const first = commands.closeCanvasDraft('a');
  expect(commands.closeCanvasDraft('a')).toBe(first);
  expect(await commands.closeCanvasDraft('b')).toBe('cancelled');
  expect(owner.askDraftClose).toHaveBeenCalledExactlyOnceWith('a');
  choice.resolve('cancel');
  expect(await first).toBe('cancelled');
});

test.each(['save', 'keep'] as const)('double close while %s is running shares the exact operation', async choice => {
  const operation = deferred<boolean | 'saved'>();
  owner.askDraftClose.mockResolvedValue(choice);
  const work = choice === 'save' ? owner.publishNamed : owner.keepDraft;
  work.mockReturnValue(operation.promise);
  const first = commands.closeCanvasDraft('a');
  await vi.waitFor(() => expect(work).toHaveBeenCalledOnce());
  expect(commands.closeCanvasDraft('a')).toBe(first);
  expect(await commands.closeCanvasDraft('b')).toBe('cancelled');
  expect(owner.askDraftClose).toHaveBeenCalledOnce();
  operation.resolve(choice === 'save' ? 'saved' : true);
  expect(await first).toBe('closed');
});

test.each(['success', 'failure', 'rejection'] as const)('a %s releases only its exact close slot', async outcome => {
  owner.askDraftClose.mockResolvedValue('keep');
  if (outcome === 'rejection') owner.keepDraft.mockRejectedValueOnce(new Error('Close failed'));
  else owner.keepDraft.mockResolvedValueOnce(outcome === 'success');
  const first = commands.closeCanvasDraft('a');
  if (outcome === 'rejection') await expect(first).rejects.toThrow('Close failed');
  else expect(await first).toBe(outcome === 'success' ? 'closed' : 'failed');
  owner.keepDraft.mockResolvedValue(true);
  const next = commands.closeCanvasDraft('b');
  expect(next).not.toBe(first);
  expect(await next).toBe('closed');
  expect(owner.askDraftClose).toHaveBeenCalledTimes(2);
});

test.each(['thread', 'lifetime'] as const)('a retired %s close cannot clear a newer scope slot', async retire => {
  const old = deferred<boolean>();
  const current = deferred<boolean>();
  owner.askDraftClose.mockResolvedValue('keep');
  owner.keepDraft.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const first = commands.closeCanvasDraft('a');
  await vi.waitFor(() => expect(owner.keepDraft).toHaveBeenCalledOnce());
  await act(async () => {
    if (retire === 'lifetime') owner.lifetimeKey = 'other-account/thread';
    root.render(<Harness threadId={retire === 'thread' ? 'other-thread' : 'thread'} />);
  });
  const next = commands.closeCanvasDraft('a');
  expect(next).not.toBe(first);
  await vi.waitFor(() => expect(owner.keepDraft).toHaveBeenCalledTimes(2));
  old.resolve(true);
  expect(await first).toBe('closed');
  expect(commands.closeCanvasDraft('a')).toBe(next);
  expect(await commands.closeCanvasDraft('b')).toBe('cancelled');
  current.resolve(true);
  expect(await next).toBe('closed');
});

test('closing an empty draft is answered with Close, which removes the draft', async () => {
  owner.askDraftClose.mockResolvedValue('discard');
  owner.discardDraft.mockResolvedValue(true);
  expect(await commands.closeCanvasDraft('a')).toBe('closed');
  expect(owner.askDraftClose).toHaveBeenCalledExactlyOnceWith('a');
  expect(owner.discardDraft).toHaveBeenCalledExactlyOnceWith('a');
  expect(owner.keepDraft).not.toHaveBeenCalled();
  expect(owner.publishNamed).not.toHaveBeenCalled();
});


test.each(['save', 'keep', 'discard'] as const)('successful %s completion survives switching threads after native work starts', async choice => {
  const operation = deferred<boolean | 'saved'>();
  owner.askDraftClose.mockResolvedValue(choice);
  const work = choice === 'save' ? owner.publishNamed : choice === 'keep' ? owner.keepDraft : owner.discardDraft;
  work.mockReturnValue(operation.promise);
  const task = commands.closeCanvasDraft('a');
  await vi.waitFor(() => expect(work).toHaveBeenCalledOnce());
  await act(async () => root.render(<Harness threadId="other-thread" />));
  operation.resolve(choice === 'save' ? 'saved' : true);
  expect(await task).toBe('closed');
});
