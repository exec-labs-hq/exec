import { expect, test, vi } from 'vitest';
import { TerminalSessionOwner } from '../TerminalSessionOwner.js';

test('thread shutdown closes the process while retaining an attached terminal view', async () => {
  const runtime = { start: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const dropped = vi.fn();
  const owner = new TerminalSessionOwner(runtime, () => 'wire', vi.fn(), dropped);
  owner.retain('thread', 'slot', '/repo');
  await owner.reveal('thread', 'slot', '/repo');
  const resume = owner.suspendThread('thread');
  await owner.closeThread('thread');
  expect(runtime.close).toHaveBeenCalledOnce();
  expect(dropped).not.toHaveBeenCalled();
  expect(owner.snapshot('thread', 'slot')?.refs).toBe(1);
  await owner.reveal('thread', 'slot', '/repo');
  await owner.restart('thread', 'slot');
  expect(runtime.start).toHaveBeenCalledOnce();
  owner.release('thread', 'slot');
  await owner.whenSettled('thread', 'slot');
  expect(dropped).toHaveBeenCalledWith('thread', 'slot');
  resume();
});

test('suspension fences new slots until the operation releases its lease', async () => {
  const runtime = { start: vi.fn(async () => {}), close: vi.fn(async () => {}) };
  const owner = new TerminalSessionOwner(runtime, () => 'wire');
  const resume = owner.suspendThread('thread');
  owner.retain('thread', 'new', '/repo');
  await owner.reveal('thread', 'new', '/repo');
  expect(runtime.start).not.toHaveBeenCalled();
  resume();
  await owner.whenSettled('thread', 'new');
  expect(runtime.start).not.toHaveBeenCalled();
  await owner.reveal('thread', 'new', '/repo');
  expect(runtime.start).toHaveBeenCalledOnce();
});
