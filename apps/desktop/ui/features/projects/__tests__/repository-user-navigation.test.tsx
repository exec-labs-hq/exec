import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useRepositoryUserNavigation } from '../hooks/useRepositoryUserNavigation.js';
const record = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/projects/navigation.js', () => ({ recordRepositoryUserNavigation: record }));

test('hydration does not write and explicit selections commit in user order', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  record.mockReset();
  let release!: () => void;
  record.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; })).mockResolvedValue(undefined);
  const errors = vi.fn(); const root = createRoot(document.createElement('div'));
  let navigation!: ReturnType<typeof useRepositoryUserNavigation>;
  const threads = [{ id: 'a', repositoryId: 'repo' }, { id: 'b', repositoryId: 'repo' }];
  function Probe() { navigation = useRepositoryUserNavigation(threads as never, errors); return null; }
  await act(async () => root.render(<Probe />));
  try {
    expect(record).not.toHaveBeenCalled();
    const actions: string[] = [];
    const a = navigation.runExplicitThreadAction('a', () => actions.push('a'));
    const b = navigation.runExplicitThreadAction('b', () => actions.push('b'));
    await Promise.resolve();
    expect(record).toHaveBeenCalledTimes(1);
    release(); await Promise.all([a, b]);
    expect(record.mock.calls).toEqual([['repo', 'a'], ['repo', 'b']]);
    expect(actions).toEqual(['b']);
    expect(errors).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

test('a newer navigation or account lifetime cancels an older pending selection', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true); record.mockReset();
  let release!: () => void;
  record.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  let navigation!: ReturnType<typeof useRepositoryUserNavigation>; let lifetime = 'account-a:home';
  const root = createRoot(document.createElement('div')); const action = vi.fn(), errors = vi.fn();
  function Probe() { navigation = useRepositoryUserNavigation([{ id: 'a', repositoryId: 'repo' }] as never, errors, lifetime); return null; }
  await act(async () => root.render(<Probe />));
  try {
    const request = navigation.runExplicitThreadAction('a', action);
    await Promise.resolve();
    lifetime = 'account-b:home'; await act(async () => root.render(<Probe />));
    release(); await request;
    expect(action).not.toHaveBeenCalled(); expect(errors).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

test('a send or Continue writer cannot proceed after its originating lifetime changes', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true); record.mockReset();
  let release!: () => void;
  record.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
  let navigation!: ReturnType<typeof useRepositoryUserNavigation>; let lifetime = 'account-a:thread-a';
  const root = createRoot(document.createElement('div'));
  function Probe() { navigation = useRepositoryUserNavigation([{ id: 'a', repositoryId: 'repo' }] as never, vi.fn(), lifetime); return null; }
  await act(async () => root.render(<Probe />));
  try {
    const request = navigation.recordThreadUse('a');
    const assertion = expect(request).rejects.toThrow('This workspace is no longer open.');
    await Promise.resolve();
    lifetime = 'account-b:thread-b'; await act(async () => root.render(<Probe />));
    release(); await assertion;
  } finally { await act(async () => root.unmount()); }
});

test('a newer destination cancels an older unresolved leave confirmation before recording', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true); record.mockReset().mockResolvedValue(undefined);
  let confirm!: (allowed: boolean) => void;
  const root = createRoot(document.createElement('div')); const actions: string[] = [];
  let navigation!: ReturnType<typeof useRepositoryUserNavigation>;
  function Probe() { navigation = useRepositoryUserNavigation([{ id: 'a', repositoryId: 'repo' }, { id: 'b', repositoryId: 'repo' }] as never, vi.fn()); return null; }
  await act(async () => root.render(<Probe />));
  try {
    const first = navigation.runExplicitThreadAction('a', () => actions.push('a'), () => new Promise(resolve => { confirm = resolve; }));
    await navigation.runExplicitThreadAction('b', () => actions.push('b'), async () => true);
    confirm(true); await first;
    expect(record.mock.calls).toEqual([['repo', 'b']]); expect(actions).toEqual(['b']);
  } finally { await act(async () => root.unmount()); }
});
