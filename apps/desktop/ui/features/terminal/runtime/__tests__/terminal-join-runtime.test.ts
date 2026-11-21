import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const pty = vi.hoisted(() => ({
  data: null as null | ((chunk: string) => void),
  sync: null as null | ((event: { nonce: string; offset: number }) => void),
  ptySync: vi.fn(),
  ptyCreate: vi.fn(async () => undefined),
  ptyResize: vi.fn(async () => undefined),
}));
vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({
  onPtyData: vi.fn(async (_id: string, handler: (chunk: string) => void) => { pty.data = handler; return () => undefined; }),
  onPtyExit: vi.fn(async () => () => undefined),
  onPtySync: vi.fn(async (_id: string, handler: (event: { nonce: string; offset: number }) => void) => { pty.sync = handler; return () => undefined; }),
  ptySync: pty.ptySync,
  ptyCreate: pty.ptyCreate,
  ptyCreateAgent: vi.fn(), ptyCreateAgentSession: vi.fn(), ptyClose: vi.fn(),
  ptyCloseThread: vi.fn(), ptyResize: pty.ptyResize,
}));

import { disposeTerminalView, terminalOwner } from '../terminalRuntime.js';
import { terminalStreamOffset } from '../terminalStreamOffsets.js';

const text = (chunks: Uint8Array[]) => chunks.map((chunk) => new TextDecoder().decode(chunk)).join('');
const received: Uint8Array[] = [];

async function join(offset: number | null, reply: { start: number; end: number; replay: string }) {
  pty.ptySync.mockImplementation(async (_id: string, nonce: string) => {
    pty.sync!({ nonce, offset: reply.end });
    return reply;
  });
  terminalOwner.adopt('t', 's', { wireId: 'running', offset });
  terminalOwner.retain('t', 's', '/w');
  terminalOwner.setDataHandler('t', 's', '/w', (data) => received.push(data));
  await terminalOwner.reveal('t', 's', '/w');
}

beforeEach(() => { received.length = 0; vi.clearAllMocks(); });
afterEach(async () => {
  terminalOwner.release('t', 's');
  await terminalOwner.whenSettled('t', 's');
  disposeTerminalView('t', 's');
});

it('joins a running terminal without creating one, and resizes it to this view', async () => {
  await join(null, { start: 0, end: 5, replay: btoa('hello') });
  expect(pty.ptyCreate).not.toHaveBeenCalled();
  expect(pty.ptyResize).toHaveBeenCalledWith('running', 80, 24);
  expect(terminalOwner.snapshot('t', 's')).toMatchObject({ state: 'live', wireId: 'running' });
});

it('with no screen to start from, takes the whole replay', async () => {
  await join(null, { start: 100, end: 105, replay: btoa('hello') });
  expect(text(received)).toBe('hello');
});

it('takes only the output after the screen it starts from, so nothing is repeated', async () => {
  await join(102, { start: 100, end: 105, replay: btoa('hello') });
  expect(text(received)).toBe('llo');
});

it('takes the whole replay when the screen is older than it reaches back', async () => {
  await join(10, { start: 100, end: 105, replay: btoa('hello') });
  expect(text(received)).toBe('hello');
});

it('counts the stream from the end of the replay, so the next hand-over knows its position', async () => {
  await join(null, { start: 0, end: 5, replay: btoa('hello') });
  expect(terminalStreamOffset('running')).toBe(5);
  pty.data!(btoa('!!'));
  expect(text(received)).toBe('hello!!');
  expect(terminalStreamOffset('running')).toBe(7);
});

it('a terminal created here counts from zero, and a worker, which joins mid-stream, does not count', async () => {
  terminalOwner.retain('t', 's2', '/w');
  await terminalOwner.reveal('t', 's2', '/w');
  const created = terminalOwner.snapshot('t', 's2')!.wireId!;
  expect(terminalStreamOffset(created)).toBe(0);
  pty.data!(btoa('abc'));
  expect(terminalStreamOffset(created)).toBe(3);
  terminalOwner.release('t', 's2');
  await terminalOwner.whenSettled('t', 's2');
  expect(terminalStreamOffset(created)).toBeUndefined();

  const worker = { kind: 'worker' as const, roleId: 'r', roleName: 'R', ptyId: 'worker-pty' };
  terminalOwner.retain('t', 's3', '/w', worker);
  await terminalOwner.reveal('t', 's3', '/w', worker);
  pty.data!(btoa('x'));
  expect(terminalStreamOffset('worker-pty')).toBeUndefined();
  terminalOwner.release('t', 's3');
  await terminalOwner.whenSettled('t', 's3');
});

it('resizes the process to the view as it is when the join finishes, not as it was when it began', async () => {
  const { views } = await import('../terminalRuntime.js');
  const term = { cols: 80, rows: 24 } as never;
  views.set('t', new Map([['s', { term, input: { dispose() {} }, resize: { dispose() {} }, linkProvider: { dispose() {} } }]]));
  pty.ptySync.mockImplementation(async (_id: string, nonce: string) => {
    // The window is fitted while the join is in flight.
    Object.assign(term as object, { cols: 200, rows: 60 });
    pty.sync!({ nonce, offset: 0 });
    return { start: 0, end: 0, replay: '' };
  });
  terminalOwner.adopt('t', 's', { wireId: 'running', offset: null });
  terminalOwner.retain('t', 's', '/w');
  await terminalOwner.reveal('t', 's', '/w');
  expect(pty.ptyResize).toHaveBeenLastCalledWith('running', 200, 60);
  views.delete('t');
});
