import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pty = vi.hoisted(() => ({
  data: null as null | ((chunk: string) => void),
  sync: null as null | ((event: { nonce: string; offset: number }) => void),
  unlistenData: vi.fn(),
  unlistenSync: vi.fn(),
  ptySync: vi.fn(),
}));
vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({
  onPtyData: vi.fn(async (_id: string, handler: (chunk: string) => void) => { pty.data = handler; return pty.unlistenData; }),
  onPtySync: vi.fn(async (_id: string, handler: (event: { nonce: string; offset: number }) => void) => { pty.sync = handler; return pty.unlistenSync; }),
  ptySync: pty.ptySync,
}));

import { joinTerminal, unseenReplay, type TerminalReplay } from '../terminalAttach.js';

const b64 = (text: string) => btoa(text);
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function harness() {
  const log: string[] = [];
  const join = {
    onReplay: (replay: TerminalReplay) => log.push(`replay:${text(replay.bytes)}@${replay.start}-${replay.end}`),
    onData: (chunk: Uint8Array) => log.push(`data:${text(chunk)}`),
  };
  return { log, join };
}
const nonceOf = () => pty.ptySync.mock.calls[0]![1] as string;

beforeEach(() => {
  pty.data = null; pty.sync = null;
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe('joinTerminal', () => {
  it('drops what was heard before the sync point, and delivers the replay before what came after', async () => {
    const { log, join } = harness();
    pty.ptySync.mockImplementation(async (_id: string, nonce: string) => {
      pty.data!(b64('old'));                              // before the mark: inside the replay
      pty.sync!({ nonce, offset: 3 });                    // the mark
      pty.data!(b64('new1'));                             // after the mark, before the reply arrives
      return { start: 0, end: 3, replay: b64('old') };
    });
    const stop = await joinTerminal('w', join);
    pty.data!(b64('new2'));
    expect(log).toEqual(['replay:old@0-3', 'data:new1', 'data:new2']);
    stop();
    expect(pty.unlistenData).toHaveBeenCalledOnce();
    expect(pty.unlistenSync).toHaveBeenCalledOnce();
  });

  it('works when the mark arrives after the reply', async () => {
    const { log, join } = harness();
    let release!: () => void;
    pty.ptySync.mockResolvedValue({ start: 5, end: 8, replay: b64('abc') });
    const joined = joinTerminal('w', join);
    await vi.waitFor(() => expect(pty.ptySync).toHaveBeenCalled());
    pty.data!(b64('pre'));
    expect(log).toEqual([]);
    release = () => pty.sync!({ nonce: nonceOf(), offset: 8 });
    release();
    pty.data!(b64('post'));
    await joined;
    expect(log).toEqual(['replay:abc@5-8', 'data:post']);
  });

  it('ignores a sync point that is not its own', async () => {
    const { log, join } = harness();
    vi.useFakeTimers();
    pty.ptySync.mockResolvedValue({ start: 0, end: 0, replay: '' });
    const joined = joinTerminal('w', join);
    const failed = expect(joined).rejects.toThrow('did not answer');
    await vi.waitFor(() => expect(pty.ptySync).toHaveBeenCalled());
    pty.sync!({ nonce: 'someone-else', offset: 0 });
    await vi.advanceTimersByTimeAsync(5_001);
    await failed;
    expect(log).toEqual([]);
    expect(pty.unlistenData).toHaveBeenCalledOnce();
    expect(pty.unlistenSync).toHaveBeenCalledOnce();
  });

  it('stops listening when the terminal cannot be synced', async () => {
    pty.ptySync.mockRejectedValue(new Error('gone'));
    await expect(joinTerminal('w', harness().join)).rejects.toThrow('gone');
    expect(pty.unlistenData).toHaveBeenCalledOnce();
    expect(pty.unlistenSync).toHaveBeenCalledOnce();
  });
});

describe('unseenReplay', () => {
  const replay = { start: 100, end: 105, bytes: new TextEncoder().encode('hello') };
  it.each([
    [null, 'hello'], [100, 'hello'], [102, 'llo'], [105, ''], [999, ''], [10, 'hello'],
  ])('from screen offset %s takes %j', (offset, expected) => {
    expect(text(unseenReplay(replay, offset))).toBe(expected);
  });
});
