import { beforeEach, describe, expect, it, vi } from 'vitest';

const owner = vi.hoisted(() => ({ snapshot: vi.fn(), adopt: vi.fn(), keepProcessOnRelease: vi.fn() }));
const offsets = vi.hoisted(() => ({ read: vi.fn() }));
const output = vi.hoisted(() => ({ drain: vi.fn(), write: vi.fn() }));
const xterm = vi.hoisted(() => ({ serialize: vi.fn() }));
vi.mock('../terminalRuntime.js', () => ({
  terminalOwner: owner,
  drainPendingTerminalOutput: output.drain,
  writeOrBufferTerminalOutput: output.write,
}));
vi.mock('../terminalStreamOffsets.js', () => ({ terminalStreamOffset: offsets.read }));
vi.mock('../terminalXterm.js', () => ({ serializeTerminalScreen: xterm.serialize }));

import { adoptTerminalHandoff, captureTerminalHandoff, keepTerminalOnRelease } from '../terminalHandoff.js';

const live = { state: 'live', wireId: 'pty-1' };

beforeEach(() => vi.clearAllMocks());

describe('terminal handoff', () => {
  it('captures the process id and screen of a live terminal', async () => {
    owner.snapshot.mockReturnValue(live);
    offsets.read.mockReturnValue(42);
    xterm.serialize.mockImplementation(async (_t: string, _s: string, readOffset: () => number | undefined) => (
      { screen: '\u001b[2Jhello', offset: readOffset() ?? null }));
    await expect(captureTerminalHandoff('t', 's')).resolves.toEqual({ wireId: 'pty-1', screen: '\u001b[2Jhello', offset: 42 });
    expect(offsets.read).toHaveBeenCalledWith('pty-1');
    expect(owner.keepProcessOnRelease).not.toHaveBeenCalled();
  });

  it.each([null, { state: 'closed', wireId: null }, { state: 'starting', wireId: 'pty-1' }])(
    'has nothing to hand over from %o', async (snapshot) => {
      owner.snapshot.mockReturnValue(snapshot);
      await expect(captureTerminalHandoff('t', 's')).resolves.toBeNull();
    },
  );

  it('gives nothing when the process changed while the screen was being read', async () => {
    owner.snapshot.mockReturnValueOnce(live).mockReturnValueOnce({ state: 'live', wireId: 'pty-2' });
    xterm.serialize.mockResolvedValue({ screen: 'x', offset: 1 });
    await expect(captureTerminalHandoff('t', 's')).resolves.toBeNull();
  });

  it('adopts by replacing any earlier replay, so repeating it never doubles the screen', () => {
    adoptTerminalHandoff('t', 's', { wireId: 'pty-1', screen: 'hi', offset: 2 });
    expect(owner.adopt).toHaveBeenCalledWith('t', 's', { wireId: 'pty-1', offset: 2 });
    expect(output.drain.mock.invocationCallOrder[0]).toBeLessThan(output.write.mock.invocationCallOrder[0]!);
    expect(new TextDecoder().decode(output.write.mock.calls[0]![2])).toBe('hi');
  });

  it('replays nothing for an empty screen, and keeps the process on release', () => {
    adoptTerminalHandoff('t', 's', { wireId: 'pty-1', screen: '', offset: null });
    expect(output.write).not.toHaveBeenCalled();
    keepTerminalOnRelease('t', 's');
    expect(owner.keepProcessOnRelease).toHaveBeenCalledWith('t', 's');
  });
});
