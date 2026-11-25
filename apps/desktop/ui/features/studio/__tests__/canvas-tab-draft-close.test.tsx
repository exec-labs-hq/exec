import { act } from 'react';
import { expect, test, vi } from 'vitest';
import type { CanvasTabCommands } from '../model/contracts.js';
import {
  Harness, commands, deferred, onError, original, owner, root,
} from './support/canvas-tab-commands-harness.js';

test.each(['save', 'keep', 'discard', 'cancel'] as const)('closing an unsaved canvas executes only the explicit %s choice', async (choice) => {
  owner.askDraftClose.mockResolvedValue(choice);
  owner.publishNamed.mockResolvedValue('saved');
  owner.keepDraft.mockResolvedValue(true);
  owner.discardDraft.mockResolvedValue(true);
  await act(async () => root.render(<Harness />));
  let result = '';
  await act(async () => { result = await commands.closeCanvasDraft(original.id); });
  expect(result).toBe(choice === 'cancel' ? 'cancelled' : 'closed');
  expect(owner.askDraftClose).toHaveBeenCalledExactlyOnceWith(original.id);
  if (choice === 'save') expect(owner.publishNamed).toHaveBeenCalledExactlyOnceWith(original.id, { reopen: false });
  else expect(owner.publishNamed).not.toHaveBeenCalled();
  if (choice === 'keep') expect(owner.keepDraft).toHaveBeenCalledExactlyOnceWith(original.id);
  else expect(owner.keepDraft).not.toHaveBeenCalled();
  if (choice === 'discard') expect(owner.discardDraft).toHaveBeenCalledExactlyOnceWith(original.id);
  else expect(owner.discardDraft).not.toHaveBeenCalled();
  expect(owner.closeTab).not.toHaveBeenCalled();
});

test('waiting for a close choice never saves, deletes or closes the canvas', async () => {
  const choice = deferred<'save' | 'keep' | 'cancel'>();
  owner.askDraftClose.mockReturnValue(choice.promise);
  await act(async () => root.render(<Harness />));
  const task = commands.closeCanvasDraft(original.id);
  expect(owner.publishNamed).not.toHaveBeenCalled();
  expect(owner.keepDraft).not.toHaveBeenCalled();
  expect(owner.closeTab).not.toHaveBeenCalled();
  await act(async () => choice.resolve('cancel'));
  expect(await task).toBe('cancelled');
});

test.each(['save', 'keep'] as const)('a failed %s leaves the canvas open', async (choice) => {
  owner.askDraftClose.mockResolvedValue(choice);
  owner.publishNamed.mockResolvedValue('failed');
  owner.keepDraft.mockResolvedValue(false);
  await act(async () => root.render(<Harness />));
  await act(async () => { expect(await commands.closeCanvasDraft(original.id)).toBe('failed'); });
  expect(owner.closeTab).not.toHaveBeenCalled();
});

test.each(['thread', 'lifetime', 'unmount', 'retirement'] as const)('an unsaved-close answer cannot affect a retired %s scope', async (retire) => {
  let retireOwner!: () => void;
  owner.registerRetirement.mockImplementation(listener => { retireOwner = listener; return () => {}; });
  const choice = deferred<'save' | 'keep' | 'cancel'>();
  owner.askDraftClose.mockReturnValue(choice.promise);
  await act(async () => root.render(<Harness />));
  const task = commands.closeCanvasDraft(original.id);
  await act(async () => {
    if (retire === 'unmount') root.render(null);
    else if (retire === 'retirement') retireOwner();
    else {
      if (retire === 'lifetime') owner.lifetimeKey = 'other-account/thread';
      root.render(<Harness threadId={retire === 'thread' ? 'other-thread' : 'thread'} />);
    }
  });
  await act(async () => choice.resolve('save'));
  expect(await task).toBe('cancelled');
  expect(owner.publishNamed).not.toHaveBeenCalled();
  expect(owner.keepDraft).not.toHaveBeenCalled();
});

const closeCompletions = (['save', 'keep'] as const).flatMap(choice =>
  (['thread', 'lifetime'] as const).flatMap(retire =>
    [true, false].map(success => [choice, retire, success] as const)));
test.each(closeCompletions)('a pending %s finishing after %s replacement preserves successful native result %s', async (choice, retire, success) => {
  const operation = deferred<boolean | 'saved' | 'failed'>();
  owner.askDraftClose.mockResolvedValue(choice);
  const work = choice === 'save' ? owner.publishNamed : owner.keepDraft;
  work.mockReturnValue(operation.promise);
  await act(async () => root.render(<Harness />));
  let task!: ReturnType<CanvasTabCommands['closeCanvasDraft']>;
  await act(async () => {
    task = commands.closeCanvasDraft(original.id);
    await vi.waitFor(() => expect(work).toHaveBeenCalledOnce());
  });
  await act(async () => {
    if (retire === 'lifetime') owner.lifetimeKey = 'other-account/thread';
    root.render(<Harness threadId={retire === 'thread' ? 'other-thread' : 'thread'} />);
  });
  await act(async () => operation.resolve(choice === 'save' ? success ? 'saved' : 'failed' : success));
  expect(await task).toBe(success ? 'closed' : 'cancelled');
  expect(onError).not.toHaveBeenCalled();
});

test('a Save that needs a name leaves the tab open and brings it into view, without an error', async () => {
  owner.askDraftClose.mockResolvedValue('save');
  owner.publishNamed.mockResolvedValue('needs-name');
  await act(async () => root.render(<Harness />));
  await act(async () => { expect(await commands.closeCanvasDraft(original.id)).toBe('cancelled'); });
  expect(owner.keepDraft).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});
