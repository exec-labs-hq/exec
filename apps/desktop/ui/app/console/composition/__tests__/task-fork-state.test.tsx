import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vitest';
import { useTaskAskAbout } from '../runtime/useTaskAskAbout.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const chip = { id: 'fork:1', label: 'Earlier task', detail: 'd', text: 'history' };

async function mount(initial: string | null) {
  let active = initial;
  let latest!: ReturnType<typeof useTaskAskAbout>;
  const host = document.createElement('div');
  const root = createRoot(host);
  const Probe = ({ id }: { id: string | null }) => { latest = useTaskAskAbout(id); return null; };
  const render = () => act(async () => root.render(<Probe id={active} />));
  await render();
  return {
    get: () => latest,
    open: async (id: string | null) => { active = id; await render(); },
    run: (fn: () => void) => act(async () => fn()),
    unmount: () => act(async () => root.unmount()),
  };
}

test('a fork waits for the next new task, carries its agent, and is gone once any task is open', async () => {
  const h = await mount('task-a');
  await h.run(() => h.get().startFork('codex', chip));
  expect(h.get().items).toEqual([]);
  await h.open(null);
  expect(h.get().items).toEqual([chip]);
  expect(h.get().forkHarnessId).toBe('codex');
  await h.open('task-b');
  expect(h.get().items).toEqual([]);
  await h.open(null);
  expect(h.get().items).toEqual([]);
  expect(h.get().forkHarnessId).toBeNull();
  await h.unmount();
});

test('removing the chip or sending clears the fork and its agent', async () => {
  const h = await mount(null);
  await h.run(() => h.get().startFork('codex', chip));
  await h.run(() => h.get().remove('fork:1'));
  expect(h.get().forkHarnessId).toBeNull();
  await h.run(() => h.get().startFork('pi', chip));
  await h.run(() => h.get().clear());
  expect(h.get().items).toEqual([]);
  expect(h.get().forkHarnessId).toBeNull();
  await h.unmount();
});

test('a newer fork replaces the pending one, including its agent and pasted history', async () => {
  const h = await mount(null);
  await h.run(() => h.get().startFork('codex', { ...chip, id: 'fork:1', text: '', pastedText: 'first' }));
  await h.run(() => h.get().startFork('pi', { ...chip, id: 'fork:2', text: '', pastedText: 'second' }));
  expect(h.get().items.map((item) => item.pastedText)).toEqual(['second']);
  expect(h.get().forkHarnessId).toBe('pi');
  await h.unmount();
});
