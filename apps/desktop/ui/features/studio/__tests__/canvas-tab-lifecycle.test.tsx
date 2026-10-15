import { act } from 'react';
import { expect, test, vi } from 'vitest';
import {
  Harness, commands, deferred, native, onError, owner, pin, project, releasePin, root, state,
} from './support/canvas-tab-commands-harness.js';

test.each(['thread', 'lifetime', 'unmount'] as const)('a stale %s operation cannot place, pin or report into its replacement', async (retire) => {
  const list = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockReturnValue(list.promise);
  await act(async () => root.render(<Harness />));
  const task = commands.openCanvasTab('old');
  await act(async () => {
    if (retire === 'unmount') root.render(null);
    else {
      if (retire === 'lifetime') owner.lifetimeKey = 'other-account/thread';
      root.render(<Harness threadId={retire === 'thread' ? 'other-thread' : 'thread'} />);
    }
  });
  await act(async () => list.resolve({ projects: [project('old')] }));
  expect(await task).toBeNull();
  expect(state.tabs).toEqual([]);
  expect(pin).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});

test('native retirement synchronously clears the sole pin and fences an opening command without a React identity change', async () => {
  let retire!: () => void;
  const off = vi.fn();
  owner.registerRetirement.mockImplementation((listener: () => void) => { retire = listener; return off; });
  const list = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockReturnValue(list.promise);
  await act(async () => root.render(<Harness />));
  const task = commands.openCanvasTab('old');
  retire();
  expect(releasePin).toHaveBeenCalledOnce();
  await act(async () => list.resolve({ projects: [project('old')] }));
  expect(await task).toBeNull();
  expect(state.tabs).toEqual([]);
  expect(pin).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(off).toHaveBeenCalledOnce();
});

test('an explicit Open after native retirement has a fresh owner and never shares an old-account pending promise', async () => {
  let retire!: () => void;
  owner.registerRetirement.mockImplementation((listener: () => void) => { retire = listener; return () => {}; });
  const oldList = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockReturnValueOnce(oldList.promise).mockResolvedValueOnce({ projects: [project('same')] });
  await act(async () => root.render(<Harness />));
  const oldTask = commands.openCanvasTab('same');
  retire();
  let freshTask!: Promise<string | null>;
  await act(async () => { freshTask = commands.openCanvasTab('same'); });
  expect(freshTask).not.toBe(oldTask);
  expect(native.list).toHaveBeenCalledTimes(2);
  const placed = await freshTask;
  expect(placed).not.toBeNull();
  await act(async () => oldList.resolve({ projects: [project('same')] }));
  expect(await oldTask).toBeNull();
  expect(state.tabs.filter((tab) => tab.kind === 'canvas')).toHaveLength(1);
  expect(pin).toHaveBeenCalledOnce();
});

test.each(['resolve', 'reject'] as const)('a picker retired during Open cannot place or report after a late list %s', async (result) => {
  const list = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockReturnValue(list.promise);
  await act(async () => root.render(<Harness />));
  let current = true;
  const open: (slug: string, expectedProjectId?: string, isCurrent?: () => boolean) => Promise<string | null> = commands.openCanvasTab;
  const task = open('one', 'cp_one', () => current);
  current = false;
  await act(async () => {
    if (result === 'resolve') list.resolve({ projects: [project('one')] });
    else list.reject(new Error('private native failure'));
  });
  expect(await task).toBeNull();
  expect(state.tabs).toEqual([]);
  expect(pin).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});
