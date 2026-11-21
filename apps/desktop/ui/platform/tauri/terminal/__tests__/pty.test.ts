import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains inert PTY commands and listener teardowns', async () => {
  const pty = await import('../pty.js');

  await pty.ptyCreate('pty_1', 'thread_1', '/repo', 120, 40);
  await pty.ptyCreateAgent('pty_2', 'thread_1', 'terminal:curated:code', 120, 40, 'Start here');
  await pty.ptyCreateAgent('pty_4', 'thread_1', 'terminal:curated:code', 120, 40);
  await pty.ptyCreateAgentSession('pty_3', 'resume_ticket', 120, 40);
  await pty.ptyWrite('pty_1', 'echo hello');
  await pty.ptyWriteAgentPrompt('pty_2', 'handover_ticket');
  await pty.ptyResize('pty_1', 100, 30);
  expect(await pty.ptySync('pty_1', 'n')).toEqual({ start: 0, end: 0, replay: '' });
  await pty.ptyClose('pty_1');
  await pty.ptyCloseThread('thread_1');

  expect(await pty.onPtySync('pty_1', vi.fn())).toBeTypeOf('function');
  expect(await pty.onPtyData('pty_1', vi.fn())).toBeTypeOf('function');
  expect(await pty.onPtyExit('pty_1', vi.fn())).toBeTypeOf('function');
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.listen).not.toHaveBeenCalled();
});

test('native PTY commands preserve opaque values, wire keys, and listener teardowns', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const unlisten = vi.fn();
  const dataHandler = vi.fn();
  const exitHandler = vi.fn();
  let dataListener: ((event: { payload: string }) => void) | undefined;
  let exitListener: ((event: { payload: { id: string; reason: string } }) => void) | undefined;
  mocks.listen.mockImplementation((event, listener) => {
    if (event === 'pty-data-pty_1') dataListener = listener as typeof dataListener;
    if (event === 'pty-exit-pty_1') exitListener = listener as typeof exitListener;
    return Promise.resolve(unlisten);
  });
  const pty = await import('../pty.js');

  await pty.ptyCreate('pty_1', 'thread_1', '/repo', 120, 40);
  await pty.ptyCreateAgent('pty_2', 'thread_1', 'terminal:curated:code', 120, 40, 'Start here');
  await pty.ptyCreateAgent('pty_4', 'thread_1', 'terminal:curated:code', 120, 40);
  await pty.ptyCreateAgentSession('pty_3', 'resume_ticket', 120, 40);
  await pty.ptyWrite('pty_1', 'echo hello');
  await pty.ptyWriteAgentPrompt('pty_2', 'handover_ticket');
  await pty.ptyResize('pty_1', 100, 30);
  await pty.ptySync('pty_1', 'nonce-1');
  await pty.ptyClose('pty_1');
  await pty.ptyCloseThread('thread_1');
  const syncHandler = vi.fn();
  let syncListener: ((event: { payload: { nonce: string; offset: number } }) => void) | undefined;
  mocks.listen.mockImplementation((event, listener) => {
    if (event === 'pty-sync-pty_1') syncListener = listener as typeof syncListener;
    if (event === 'pty-data-pty_1') dataListener = listener as typeof dataListener;
    if (event === 'pty-exit-pty_1') exitListener = listener as typeof exitListener;
    return Promise.resolve(unlisten);
  });
  await expect(pty.onPtySync('pty_1', syncHandler)).resolves.toBe(unlisten);
  syncListener!({ payload: { nonce: 'nonce-1', offset: 9 } });
  expect(syncHandler).toHaveBeenCalledWith({ nonce: 'nonce-1', offset: 9 });
  mocks.listen.mockClear();
  await expect(pty.onPtyData('pty_1', dataHandler)).resolves.toBe(unlisten);
  await expect(pty.onPtyExit('pty_1', exitHandler)).resolves.toBe(unlisten);

  dataListener!({ payload: 'aGVsbG8=' });
  const exit = { id: 'pty_1', reason: 'eof' };
  exitListener!({ payload: exit });

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['pty_create', { id: 'pty_1', thread_id: 'thread_1', cwd: '/repo', cols: 120, rows: 40 }],
    ['pty_create_agent', {
      id: 'pty_2',
      thread_id: 'thread_1',
      agent_id: 'terminal:curated:code',
      cols: 120,
      rows: 40,
      prompt: 'Start here',
    }],
    ['pty_create_agent', {
      id: 'pty_4',
      thread_id: 'thread_1',
      agent_id: 'terminal:curated:code',
      cols: 120,
      rows: 40,
      prompt: null,
    }],
    ['pty_create_agent_session', { id: 'pty_3', ticket_id: 'resume_ticket', cols: 120, rows: 40 }],
    ['pty_write', { id: 'pty_1', data: 'echo hello' }],
    ['pty_write_agent_prompt', { id: 'pty_2', ticket_id: 'handover_ticket' }],
    ['pty_resize', { id: 'pty_1', cols: 100, rows: 30 }],
    ['pty_sync', { id: 'pty_1', nonce: 'nonce-1' }],
    ['pty_close', { id: 'pty_1' }],
    ['pty_close_thread', { thread_id: 'thread_1' }],
  ]);
  expect(mocks.listen).toHaveBeenNthCalledWith(1, 'pty-data-pty_1', expect.any(Function));
  expect(mocks.listen).toHaveBeenNthCalledWith(2, 'pty-exit-pty_1', expect.any(Function));
  expect(dataHandler).toHaveBeenCalledWith('aGVsbG8=');
  expect(exitHandler).toHaveBeenCalledWith(exit);
});
