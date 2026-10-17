import { afterEach, expect, it, vi } from 'vitest';
import { OwnedTasks } from '../host/owned-tasks.js';

afterEach(() => vi.useRealTimers());

it('bounds queued work and cancels timers before they can run after disposal', async () => {
  vi.useFakeTimers();
  const tasks = new OwnedTasks();
  let calls = 0;
  for (let i = 0; i < 128; i++) tasks.schedule(30, async () => { calls++; });
  expect(() => tasks.schedule(30, async () => {})).toThrow('queue is full');
  await tasks.dispose();
  await vi.runAllTimersAsync();
  expect(calls).toBe(0);
  expect(() => tasks.schedule(0, async () => {})).toThrow('disposed');
});

it('drains active work and surfaces its failure without an unhandled rejection', async () => {
  vi.useFakeTimers();
  const tasks = new OwnedTasks();
  let reject!: (error: Error) => void;
  tasks.schedule(0, () => new Promise((_, fail) => { reject = fail; }));
  await vi.advanceTimersByTimeAsync(0);
  const disposed = tasks.dispose();
  const outcome = expect(disposed).rejects.toThrow('background work failed');
  reject(new Error('generation failed'));
  await outcome;
});
