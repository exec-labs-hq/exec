import { describe, expect, it, vi } from 'vitest';
import { TerminalSessionOwner } from '../TerminalSessionOwner.js';
import { terminalFailureReason } from '../failure.js';
import type { TerminalRuntime } from '../contracts.js';

describe('worker terminal session lifecycle and failure mapping', () => {
  it('maps terminal_not_found error code to terminal_closed', () => {
    const error = { code: 'terminal_not_found', message: 'This terminal is no longer running.' };
    expect(terminalFailureReason(error)).toBe('terminal_closed');
  });

  it('transitions session to closed when worker PTY is not found during reveal', async () => {
    const mockRuntime: TerminalRuntime = {
      start: vi.fn().mockRejectedValue({ code: 'terminal_not_found', message: 'This terminal is no longer running.' }),
      close: vi.fn(),
    };

    const owner = new TerminalSessionOwner(mockRuntime, () => 'wire-1');
    const threadId = 'thread-1';
    const slotId = 'worker-slot-1';

    owner.retain(threadId, slotId, '/tmp', {
      kind: 'worker',
      workerId: 'worker-1',
      roleId: 'builtin_investigator',
      roleName: 'Investigator',
      ptyId: 'worker-slot-1',
    });

    await owner.reveal(threadId, slotId, '/tmp', {
      kind: 'worker',
      workerId: 'worker-1',
      roleId: 'builtin_investigator',
      roleName: 'Investigator',
      ptyId: 'worker-slot-1',
    });

    // Session must be closed with lastFailure = 'terminal_closed'
    const snapshot = owner.retain(threadId, slotId, '/tmp');
    expect(snapshot.state).toBe('closed');
    expect(snapshot.lastFailure).toBe('terminal_closed');
  });

  it('notifies views when worker output first becomes available', async () => {
    const dataHandler: { current: ((data: Uint8Array) => void) | null } = { current: null };
    const mockRuntime: TerminalRuntime = {
      start: vi.fn().mockImplementation(async (request) => {
        dataHandler.current = request.onData;
      }),
      close: vi.fn(),
    };
    const owner = new TerminalSessionOwner(mockRuntime, () => 'wire-1');
    const threadId = 'thread-1';
    const slotId = 'worker-slot-1';
    const launch = {
      kind: 'worker' as const,
      workerId: 'worker-1',
      roleId: 'builtin_investigator',
      roleName: 'Investigator',
      ptyId: 'worker-slot-1',
    };
    owner.retain(threadId, slotId, '/tmp', launch);
    await owner.reveal(threadId, slotId, '/tmp', launch);
    const changed = vi.fn();
    const unsubscribe = owner.subscribe(changed);

    expect(dataHandler.current).not.toBeNull();
    dataHandler.current?.(new Uint8Array([1]));

    expect(owner.snapshot(threadId, slotId)?.outputBytes).toBe(1);
    expect(changed).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  describe('dismissing the view', () => {
    const worker = { kind: 'worker' as const, workerId: 'worker-1', roleId: 'r', roleName: 'R', ptyId: 'worker-pty' };
    const open = async (launch: Parameters<TerminalSessionOwner['retain']>[3]) => {
      const runtime: TerminalRuntime = { start: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined) };
      const owner = new TerminalSessionOwner(runtime, () => 'wire-1');
      owner.retain('thread-1', 'slot-1', '/tmp', launch);
      await owner.reveal('thread-1', 'slot-1', '/tmp', launch);
      return { owner, runtime };
    };

    it('leaves a running worker alive so reopening reaches the same session', async () => {
      const { owner, runtime } = await open(worker);
      owner.release('thread-1', 'slot-1');
      await owner.whenSettled('thread-1', 'slot-1');
      expect(runtime.close).toHaveBeenCalledWith('worker-pty', 'detach');

      owner.retain('thread-1', 'slot-1', '/tmp', worker);
      await owner.reveal('thread-1', 'slot-1', '/tmp', worker);
      expect(runtime.start).toHaveBeenLastCalledWith(expect.objectContaining({ wireId: 'worker-pty' }));
    });

    it('still ends the worker when its thread shuts down', async () => {
      const { owner, runtime } = await open(worker);
      await owner.closeThread('thread-1');
      expect(runtime.close).toHaveBeenCalledWith('worker-pty', 'terminate');
    });

    it('still ends an ordinary terminal when its view is dismissed', async () => {
      const { owner, runtime } = await open({ kind: 'shell' });
      owner.release('thread-1', 'slot-1');
      await owner.whenSettled('thread-1', 'slot-1');
      expect(runtime.close).toHaveBeenCalledWith('wire-1', 'terminate');
    });
  });
});
