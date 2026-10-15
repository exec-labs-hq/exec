import { expect, test, vi } from 'vitest';
import { createProjectLifecycle } from '../runtime/project-lifecycle.js';

function fixture() {
  const ports = {
    isLive: () => true, getEditor: () => null,
    settleInput: vi.fn(), getOpening: () => null,
    getNativePending: () => null as Promise<unknown> | null,
    getPendingDrain: () => null,
    drain: vi.fn(async () => {}), needsRecovery: () => true,
    isSettled: () => false, recover: vi.fn(async () => {}),
    closeNative: vi.fn(async () => {}),
  };
  return { ports, lifecycle: createProjectLifecycle(ports) };
}

test('ignoring an unsaved canvas closes its client without recovering or flushing unwanted edits', async () => {
  const { ports, lifecycle } = fixture();
  ports.recover.mockRejectedValue(new Error('offline'));
  ports.drain.mockRejectedValue(new Error('unsaved edit could not sync'));
  await lifecycle.discard();
  expect(ports.recover).not.toHaveBeenCalled();
  expect(ports.drain).not.toHaveBeenCalled();
  expect(ports.settleInput).not.toHaveBeenCalled();
  expect(ports.closeNative).toHaveBeenCalledOnce();
});

test('discard waits for the in-flight native call and concurrent discards share the same close', async () => {
  const { ports, lifecycle } = fixture();
  let finish!: () => void;
  ports.getNativePending = () => new Promise<void>(resolve => { finish = resolve; });
  const first = lifecycle.discard();
  expect(lifecycle.discard()).toBe(first);
  await Promise.resolve();
  expect(ports.closeNative).not.toHaveBeenCalled();
  finish();
  await first;
  expect(ports.closeNative).toHaveBeenCalledOnce();
});

test('a failed native release still refuses discard and an explicit retry can close it', async () => {
  const { ports, lifecycle } = fixture();
  ports.closeNative.mockRejectedValueOnce(new Error('busy'));
  await expect(lifecycle.discard()).rejects.toThrow('busy');
  await expect(lifecycle.discard()).resolves.toBeUndefined();
  expect(ports.closeNative).toHaveBeenCalledTimes(2);
});

test('discard does not issue native work after its account retires during an in-flight call', async () => {
  const { ports, lifecycle } = fixture();
  let live = true;
  let finish!: () => void;
  ports.isLive = () => live;
  ports.getNativePending = () => new Promise<void>(resolve => { finish = resolve; });
  const closing = lifecycle.discard();
  await Promise.resolve();
  live = false;
  finish();
  await expect(closing).rejects.toThrow('Canvas owner is no longer active');
  expect(ports.closeNative).not.toHaveBeenCalled();
});
