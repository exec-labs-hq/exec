import { describe, expect, it, vi } from 'vitest';

import type { TerminalRuntime } from '../contracts.js';
import { TerminalSessionOwner } from '../TerminalSessionOwner.js';

function setup() {
  const runtime: TerminalRuntime = { start: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined) };
  let minted = 0;
  const owner = new TerminalSessionOwner(runtime, () => `minted-${++minted}`);
  return { runtime, owner };
}

describe('a terminal process handed from one window to another', () => {
  it('attaches to the adopted process instead of creating one, once', async () => {
    const { runtime, owner } = setup();
    owner.adopt('t', 's', { wireId: 'running-pty', offset: 7 });
    owner.retain('t', 's', '/w');
    await owner.reveal('t', 's', '/w');
    expect(runtime.start).toHaveBeenLastCalledWith(expect.objectContaining({ wireId: 'running-pty', attach: { offset: 7 } }));
    expect(owner.snapshot('t', 's')?.wireId).toBe('running-pty');

    owner.release('t', 's');
    await owner.whenSettled('t', 's');
    owner.retain('t', 's', '/w');
    await owner.reveal('t', 's', '/w');
    expect(runtime.start).toHaveBeenLastCalledWith(expect.objectContaining({ wireId: 'minted-1', attach: null }));
  });

  it('forgets an adoption when its thread shuts down', async () => {
    const { runtime, owner } = setup();
    owner.adopt('t', 's', { wireId: 'running-pty', offset: 7 });
    await owner.closeThread('t');
    owner.retain('t', 's', '/w');
    await owner.reveal('t', 's', '/w');
    expect(runtime.start).toHaveBeenLastCalledWith(expect.objectContaining({ wireId: 'minted-1', attach: null }));
  });

  it('ends the process on release by default, and only detaches once it is kept for another window', async () => {
    const { runtime, owner } = setup();
    owner.retain('t', 's', '/w');
    await owner.reveal('t', 's', '/w');
    owner.release('t', 's');
    await owner.whenSettled('t', 's');
    expect(runtime.close).toHaveBeenLastCalledWith('minted-1', 'terminate');

    owner.retain('t', 's', '/w');
    await owner.reveal('t', 's', '/w');
    owner.keepProcessOnRelease('t', 's');
    owner.release('t', 's');
    await owner.whenSettled('t', 's');
    expect(runtime.close).toHaveBeenLastCalledWith('minted-2', 'detach');
  });

  it('still ends a kept process when its worktree is being removed', async () => {
    const { runtime, owner } = setup();
    owner.retain('t', 's', '/w');
    await owner.reveal('t', 's', '/w');
    owner.keepProcessOnRelease('t', 's');
    owner.suspendThread('t');
    await owner.closeThread('t');
    expect(runtime.close).toHaveBeenLastCalledWith('minted-1', 'terminate');
  });
});
