import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useRepositoryWorktreeChoice } from '../hooks/useRepositoryWorktreeChoice.js';

const ports = vi.hoisted(() => ({ resolve: vi.fn(), record: vi.fn(), create: vi.fn() }));
vi.mock('../../../platform/tauri/projects/navigation.js', () => ({ resolveRepositoryUserNavigation: ports.resolve, recordRepositoryUserNavigation: ports.record }));
vi.mock('../../../platform/tauri/projects/starts.js', () => ({ startCreateThreadWorktree: ports.create }));
let cleanup = () => {};
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function setup() {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  let hook!: ReturnType<typeof useRepositoryWorktreeChoice>;
  const a = { id: 'a', repositoryId: 'repo', state: 'active', worktreePath: '/a', lastActive: 1, loopId: 'loop' };
  const b = { id: 'b', repositoryId: 'repo', state: 'active', worktreePath: '/b', lastActive: 999 };
  const input = { userId: 'account-a', workspace: { value: { repositories: [{ id: 'repo', name: 'Exec' }], threads: [a, b] }, setValue: vi.fn() }, operations: { runOperation: vi.fn(async (value: unknown) => value) } };
  ports.resolve.mockResolvedValue(null); ports.record.mockResolvedValue({});
  function Probe() { hook = useRepositoryWorktreeChoice(input as never); return null; }
  await act(async () => root.render(<Probe />));
  cleanup = () => act(() => root.unmount());
  return { get hook() { return hook; }, a, b, input, rerender: () => act(async () => root.render(<Probe />)), unmount: () => cleanup() };
}

test('an absent pointer offers existing worktrees without selecting the most active or creating', async () => {
  const state = await setup(); let result!: Promise<unknown>;
  await act(async () => { result = state.hook.resolveRepositoryWorktree('repo', 'Preserve draft'); await Promise.resolve(); });
  expect(state.hook.worktreeChoice?.threads).toEqual([state.a, state.b]);
  expect(ports.create).not.toHaveBeenCalled(); expect(ports.record).not.toHaveBeenCalled();
  await act(async () => state.hook.worktreeChoice?.onSelect('a'));
  await expect(result).resolves.toEqual(state.a);
  expect(ports.record).toHaveBeenCalledWith('repo', 'a');
});

test('cancel resolves recovery without changing the destination or creating work', async () => {
  const state = await setup(); let result!: Promise<unknown>;
  await act(async () => { result = state.hook.resolveRepositoryWorktree('repo'); await Promise.resolve(); });
  await act(async () => state.hook.worktreeChoice?.onCancel());
  await expect(result).resolves.toBeNull(); expect(ports.record).not.toHaveBeenCalled();
});

test('resolver preserves Loop metadata already loaded in the workspace', async () => {
  const state = await setup(); ports.resolve.mockResolvedValue({ id: state.a.id, repositoryId: 'repo', state: 'active', worktreePath: '/a' });
  await expect(state.hook.resolveRepositoryWorktree('repo')).resolves.toMatchObject({ loopId: 'loop' });
  expect(state.hook.worktreeChoice).toBeNull();
});

test('explicit create retries retain one request identity and the accepted target', async () => {
  const state = await setup(); let result!: Promise<unknown>;
  ports.create.mockRejectedValueOnce(new Error('Lost response')).mockResolvedValueOnce(state.a);
  await act(async () => { result = state.hook.resolveRepositoryWorktree('repo', 'Create this'); await Promise.resolve(); });
  await act(async () => state.hook.worktreeChoice?.onCreate());
  expect(state.hook.worktreeChoice?.error).toBeTruthy();
  await act(async () => state.hook.worktreeChoice?.onCreate());
  await expect(result).resolves.toEqual(state.a);
  expect(ports.create.mock.calls[0]).toEqual(ports.create.mock.calls[1]);
  expect(ports.create.mock.calls[0]?.[2]).toMatch(/^[0-9a-f-]{36}$/);
});

test('an account change cancels an installed picker and ignores an old pending lookup', async () => {
  const state = await setup(); let result!: Promise<unknown>;
  await act(async () => { result = state.hook.resolveRepositoryWorktree('repo'); await Promise.resolve(); });
  state.input.userId = 'account-b'; await state.rerender();
  expect(state.hook.worktreeChoice).toBeNull();
  await expect(result).resolves.toBeNull();
  let release!: (value: unknown) => void;
  ports.resolve.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  result = state.hook.resolveRepositoryWorktree('repo');
  state.input.userId = 'account-c'; await state.rerender();
  await act(async () => release(state.a));
  await expect(result).resolves.toBeNull();
  expect(state.input.workspace.setValue).not.toHaveBeenCalled();
});

test('a lookup completing after unmount cannot install an orphaned picker', async () => {
  const state = await setup(); let release!: (value: unknown) => void; const resolved = vi.fn();
  ports.resolve.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  void state.hook.resolveRepositoryWorktree('repo').then(resolved);
  state.unmount(); cleanup = () => {};
  await act(async () => release(null));
  expect(resolved).toHaveBeenCalledWith(null);
});

test('a creation result after account change cannot write or insert the old workspace', async () => {
  const state = await setup(); let result!: Promise<unknown>; let release!: (value: unknown) => void;
  ports.create.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await act(async () => { result = state.hook.resolveRepositoryWorktree('repo'); await Promise.resolve(); });
  await act(async () => state.hook.worktreeChoice?.onCreate());
  state.input.userId = 'account-b'; await state.rerender();
  await act(async () => release(state.a));
  await expect(result).resolves.toBeNull();
  expect(ports.record).not.toHaveBeenCalled();
  expect(state.input.workspace.setValue).not.toHaveBeenCalled();
});

test('removing the project cancels its pending picker instead of leaving Home busy behind invisible recovery', async () => {
  const state = await setup(); let result!: Promise<unknown>; const settled = vi.fn();
  await act(async () => { result = state.hook.resolveRepositoryWorktree('repo'); await Promise.resolve(); });
  void result.then(settled);
  state.input.workspace.value.repositories = []; await state.rerender();
  expect(state.hook.worktreeChoice).toBeNull();
  expect(settled).toHaveBeenCalledWith(null);
});

test('departing Home before an absent-pointer response cannot install a stale picker', async () => {
  const state = await setup(); const controller = new AbortController(); const settled = vi.fn();
  let release!: (value: unknown) => void;
  ports.resolve.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  void state.hook.resolveRepositoryWorktree('repo', 'Old Home draft', controller.signal).then(settled);
  await act(async () => controller.abort());
  await act(async () => release(null));
  expect(state.hook.worktreeChoice).toBeNull();
  expect(settled).toHaveBeenCalledWith(null);
  expect(ports.create).not.toHaveBeenCalled(); expect(ports.record).not.toHaveBeenCalled();
});

test('departing Home dismisses its installed picker and stale controls cannot create work', async () => {
  const state = await setup(); const controller = new AbortController(); const settled = vi.fn();
  await act(async () => { void state.hook.resolveRepositoryWorktree('repo', 'Old draft', controller.signal).then(settled); });
  const stale = state.hook.worktreeChoice;
  expect(stale).not.toBeNull();
  await act(async () => controller.abort());
  expect(state.hook.worktreeChoice).toBeNull(); expect(settled).toHaveBeenCalledWith(null);
  await act(async () => { stale?.onCreate(); stale?.onSelect('a'); });
  expect(ports.create).not.toHaveBeenCalled(); expect(ports.record).not.toHaveBeenCalled();
});

test('a worktree creation completing after Home departure cannot record or reveal the stale target', async () => {
  const state = await setup(); const controller = new AbortController(); const settled = vi.fn();
  let release!: (value: unknown) => void;
  ports.create.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await act(async () => { void state.hook.resolveRepositoryWorktree('repo', 'Old draft', controller.signal).then(settled); });
  await act(async () => state.hook.worktreeChoice?.onCreate());
  await act(async () => controller.abort());
  await act(async () => release(state.a));
  expect(state.hook.worktreeChoice).toBeNull(); expect(settled).toHaveBeenCalledWith(null);
  expect(ports.record).not.toHaveBeenCalled(); expect(state.input.workspace.setValue).not.toHaveBeenCalled();
});
