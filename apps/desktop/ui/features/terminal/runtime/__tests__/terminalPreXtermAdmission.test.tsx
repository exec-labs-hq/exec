import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const callOrder: string[] = [];
  const dataCallbacks = new Map<string, (chunk: string) => void>();
  const exitCallbacks = new Map<string, () => void>();
  let xtermImportCount = 0;
  let xtermImportGate: (() => Promise<{ terminalViewRecord: (threadId: string, slotId: string) => unknown }>) | null = null;

  return {
    callOrder,
    dataCallbacks,
    exitCallbacks,
    getXtermImportCount: () => xtermImportCount,
    resetXtermMock: () => { xtermImportCount = 0; xtermImportGate = null; },
    setXtermImportGate: (gate: (() => Promise<{ terminalViewRecord: (threadId: string, slotId: string) => unknown }>) | null) => {
      xtermImportGate = gate;
    },
    loadXtermMock: async () => {
      xtermImportCount += 1;
      if (xtermImportGate) return xtermImportGate();
      throw new Error('terminalXterm.js should not be imported during background PTY admission');
    },
    onPtyData: vi.fn(async (wireId: string, cb: (chunk: string) => void) => {
      callOrder.push(`onPtyData:${wireId}`);
      dataCallbacks.set(wireId, cb);
      return () => { dataCallbacks.delete(wireId); };
    }),
    onPtyExit: vi.fn(async (wireId: string, cb: () => void) => {
      callOrder.push(`onPtyExit:${wireId}`);
      exitCallbacks.set(wireId, cb);
      return () => { exitCallbacks.delete(wireId); };
    }),
    ptyClose: vi.fn(async (wireId: string) => { callOrder.push(`ptyClose:${wireId}`); }),
    ptyCloseThread: vi.fn(async () => undefined),
    ptyCreate: vi.fn(async (wireId: string, _t: string, _c: string, cols: number, rows: number) => {
      callOrder.push(`ptyCreate:${wireId}:${cols}x${rows}`);
    }),
    ptyCreateAgent: vi.fn(async (wireId: string, _t: string, agentId: string, cols: number, rows: number) => {
      callOrder.push(`ptyCreateAgent:${wireId}:${agentId}:${cols}x${rows}`);
    }),
    ptyCreateAgentSession: vi.fn(async (wireId: string, ticketId: string, cols: number, rows: number) => {
      callOrder.push(`ptyCreateAgentSession:${wireId}:${ticketId}:${cols}x${rows}`);
    }),
    ptyResize: vi.fn(async (wireId: string, cols: number, rows: number) => {
      callOrder.push(`ptyResize:${wireId}:${cols}x${rows}`);
    }),
    ptyWrite: vi.fn(async (wireId: string, data: string) => {
      callOrder.push(`ptyWrite:${wireId}`);
      dataCallbacks.get(wireId)?.(btoa(data));
    }),
    paneGate: null as (() => Promise<{ TerminalPane: () => null }>) | null,
  };
});

vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({
  onPtyData: mocks.onPtyData,
  onPtyExit: mocks.onPtyExit,
  ptyClose: mocks.ptyClose,
  ptyCloseThread: mocks.ptyCloseThread,
  ptyCreate: mocks.ptyCreate,
  ptyCreateAgent: mocks.ptyCreateAgent,
  ptyCreateAgentSession: mocks.ptyCreateAgentSession,
  ptyResize: mocks.ptyResize,
  ptyWrite: mocks.ptyWrite,
  ptyWriteAgentPrompt: vi.fn(),
}));

vi.mock('../../../orchestration/public.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../orchestration/public.js')>(),
  useThreadRun: () => null,
}));

vi.mock('../../components/TerminalPane.js', () =>
  mocks.paneGate ? mocks.paneGate() : new Promise(() => undefined),
);

vi.mock('../terminalXterm.js', () => mocks.loadXtermMock());

import { TerminalView } from '../../components/TerminalView.js';
import { confirmTerminalLaunch, sendTerminalPrompt } from '../terminalPromptDelivery.js';
import {
  closeTerminalThread, disposeTerminalView, drainPendingTerminalOutput, MAX_PENDING_TERMINAL_BYTES,
  terminalOwner, terminalScreenText, views, type TerminalViewEntry, writeOrBufferTerminalOutput,
} from '../terminalRuntime.js';
import { useTerminalTabRetention, type RetainedTerminalTab } from '../useTerminalTabRetention.js';

describe('pre-xterm terminal admission and atomic byte queue', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    mocks.callOrder.length = 0; mocks.dataCallbacks.clear(); mocks.exitCallbacks.clear();
    mocks.paneGate = null; mocks.resetXtermMock(); vi.clearAllMocks();
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  });

  afterEach(async () => {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
    vi.useRealTimers();
    await act(async () => root.unmount());
    host.remove();
    await closeTerminalThread('th-admit');
    for (const slot of ['slot-1', 'slot-dialog', 'slot-fg']) disposeTerminalView('th-admit', slot);
    disposeTerminalView('th-queue', 'slot-q');
  });

  it('subscribes onPtyData and onPtyExit and spawns PTY across all launch kinds without importing terminalXterm', async () => {
    const cases = [
      { slot: 's-shell', launch: { kind: 'shell' as const } },
      { slot: 's-agent', launch: { kind: 'agent' as const, agentId: 'claude', agentName: 'Claude', icon: 'c' } },
      { slot: 's-fork', launch: { kind: 'agent-session' as const, ticketId: 'tk-1', agentName: 'Claude', icon: 'c' } },
      { slot: 's-worker', launch: { kind: 'worker' as const, workerId: 'w-1', roleId: 'r', roleName: 'Reviewer', ptyId: 'pty-worker-1' } },
    ];

    for (const item of cases) {
      terminalOwner.retain('th-admit', item.slot, '/repo', item.launch);
      terminalOwner.setDataHandler('th-admit', item.slot, '/repo', (c) => writeOrBufferTerminalOutput('th-admit', item.slot, c), item.launch);
      await terminalOwner.reveal('th-admit', item.slot, '/repo', item.launch);
    }

    expect(mocks.getXtermImportCount()).toBe(0);
    expect(mocks.onPtyData).toHaveBeenCalledTimes(4);
    expect(mocks.onPtyExit).toHaveBeenCalledTimes(4);

    // Worker attaches listeners BEFORE resizing its PTY so early stdout/exit cannot be missed.
    const workerDataIdx = mocks.callOrder.indexOf('onPtyData:pty-worker-1');
    const workerExitIdx = mocks.callOrder.indexOf('onPtyExit:pty-worker-1');
    const workerResizeIdx = mocks.callOrder.indexOf('ptyResize:pty-worker-1:80x24');
    expect(workerDataIdx).toBeGreaterThanOrEqual(0);
    expect(workerExitIdx).toBeGreaterThan(workerDataIdx);
    expect(workerResizeIdx).toBeGreaterThan(workerExitIdx);

    mocks.dataCallbacks.get('pty-worker-1')?.(btoa('early-worker-line\n'));
    const drained = drainPendingTerminalOutput('th-admit', 's-worker');
    expect(new TextDecoder().decode(drained[0])).toBe('early-worker-line\n');
  });

  it('preserves FIFO chunk order, bounds pre-xterm memory to MAX_PENDING_TERMINAL_BYTES, and clears on disposeTerminalView', () => {
    const half = Math.floor(MAX_PENDING_TERMINAL_BYTES / 2);
    const c1 = new Uint8Array(half).fill(1);
    const c2 = new Uint8Array(half).fill(2);
    const c3 = new Uint8Array(256).fill(3);

    writeOrBufferTerminalOutput('th-queue', 'slot-q', c1);
    writeOrBufferTerminalOutput('th-queue', 'slot-q', c2);
    writeOrBufferTerminalOutput('th-queue', 'slot-q', c3);

    const drained = drainPendingTerminalOutput('th-queue', 'slot-q');
    expect(drained).toHaveLength(2);
    expect(drained[0]).toBe(c2);
    expect(drained[1]).toBe(c3);
    expect(drained.reduce((sum, item) => sum + item.byteLength, 0)).toBeLessThanOrEqual(MAX_PENDING_TERMINAL_BYTES);
    expect(drainPendingTerminalOutput('th-queue', 'slot-q')).toEqual([]);

    // Oversized single chunk keeps only the trailing MAX_PENDING_TERMINAL_BYTES slice and clears on disposeTerminalView.
    const huge = new Uint8Array(MAX_PENDING_TERMINAL_BYTES + 64).fill(7);
    huge.fill(9, 64);
    writeOrBufferTerminalOutput('th-queue', 'slot-q', huge);
    const sliced = drainPendingTerminalOutput('th-queue', 'slot-q');
    expect(sliced).toHaveLength(1);
    expect(sliced[0]!.byteLength).toBe(MAX_PENDING_TERMINAL_BYTES);
    expect(sliced[0]![0]).toBe(9);

    writeOrBufferTerminalOutput('th-queue', 'slot-q', new Uint8Array([42]));
    disposeTerminalView('th-queue', 'slot-q');
    expect(drainPendingTerminalOutput('th-queue', 'slot-q')).toEqual([]);
  });

  it('keeps strict FIFO output order when view mounts before background xterm import resolves and tolerates chunk failure', async () => {
    let resolveBgImport!: (mod: { terminalViewRecord: (threadId: string, slotId: string) => unknown }) => void;
    mocks.setXtermImportGate(() => new Promise((resolve) => { resolveBgImport = resolve; }));

    const written: string[] = [];
    const mountViewNow = (threadId: string, slotId: string): TerminalViewEntry => {
      const existing = views.get(threadId)?.get(slotId);
      if (existing) return existing;
      const entry: TerminalViewEntry = {
        term: {
          cols: 100, rows: 30,
          buffer: { active: { baseY: 0, getLine: () => undefined } },
          write: (data) => { written.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); },
          dispose: vi.fn(),
        },
        input: { dispose: vi.fn() }, resize: { dispose: vi.fn() }, linkProvider: { dispose: vi.fn() },
      };
      const slots = views.get(threadId) ?? new Map<string, TerminalViewEntry>();
      slots.set(slotId, entry);
      views.set(threadId, slots);
      for (const chunk of drainPendingTerminalOutput(threadId, slotId)) entry.term.write(chunk);
      return entry;
    };

    const launch = { kind: 'agent' as const, agentId: 'claude', agentName: 'Claude', icon: 'c' };
    const tabs: RetainedTerminalTab[] = [{ threadId: 'th-admit', slotId: 'slot-1', cwd: '/repo', launch, startOnRetain: true }];
    function Harness({ items }: { items: readonly RetainedTerminalTab[] }): null {
      useTerminalTabRetention(items);
      return null;
    }

    await act(async () => { root.render(<Harness items={tabs} />); });
    const wireId = terminalOwner.snapshot('th-admit', 'slot-1')?.wireId;
    expect(wireId).toBeTruthy();

    mocks.dataCallbacks.get(wireId!)?.(btoa('chunk-1|'));
    mocks.dataCallbacks.get(wireId!)?.(btoa('chunk-2|'));

    mountViewNow('th-admit', 'slot-1');
    terminalOwner.setDataHandler('th-admit', 'slot-1', '/repo', (data) => writeOrBufferTerminalOutput('th-admit', 'slot-1', data), launch);
    mocks.dataCallbacks.get(wireId!)?.(btoa('chunk-3'));

    await act(async () => { resolveBgImport({ terminalViewRecord: mountViewNow }); await Promise.resolve(); });
    expect(written).toEqual(['chunk-1|', 'chunk-2|', 'chunk-3']);

    mocks.setXtermImportGate(() => Promise.reject(new Error('chunk network error')));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      await act(async () => {
        root.render(<Harness items={[...tabs, { threadId: 'th-admit', slotId: 'slot-fail', cwd: '/repo', launch, startOnRetain: true }]} />);
        await Promise.resolve();
      });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('exposes pre-xterm and in-flight startup dialogs via terminalScreenText to block premature prompt injection', async () => {
    const actualXterm = await vi.importActual<typeof import('../terminalXterm.js')>('../terminalXterm.js');
    vi.useFakeTimers();
    const launch = { kind: 'agent' as const, agentId: 'claude', agentName: 'Claude', icon: 'c' };
    terminalOwner.retain('th-admit', 'slot-dialog', '/repo', launch);
    terminalOwner.setDataHandler('th-admit', 'slot-dialog', '/repo', (c) => writeOrBufferTerminalOutput('th-admit', 'slot-dialog', c), launch);
    await terminalOwner.reveal('th-admit', 'slot-dialog', '/repo', launch);
    const wireId = terminalOwner.snapshot('th-admit', 'slot-dialog')!.wireId!;

    mocks.dataCallbacks.get(wireId)?.(btoa('\x1b]0;Claude\x07\x1b[1;33mDo\x1b[1Cyou\x1b[1Ctrust\x1b[1Cthe\x1b[1Ccontents\x1b[1Cof\x1b[1Cthis\x1b[1Cfolder?\x1b[0m\r\n'));
    expect(terminalScreenText('th-admit', 'slot-dialog')).toContain('Do you trust the contents of this folder?');

    const delivery = sendTerminalPrompt('th-admit', 'slot-dialog', 'Claude', 'Ship fix', true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mocks.ptyWrite).not.toHaveBeenCalled();

    const record = actualXterm.terminalViewRecord('th-admit', 'slot-dialog');
    // Immediately after terminalViewRecord drains pendingOutput, xterm's write is still async in flight!
    expect(terminalScreenText('th-admit', 'slot-dialog')).toContain('Do you trust the contents of this folder?');
    await vi.advanceTimersByTimeAsync(400);
    expect(mocks.ptyWrite).not.toHaveBeenCalled();

    record.term.reset();
    mocks.dataCallbacks.get(wireId)?.(btoa('Ready> '));
    await vi.advanceTimersByTimeAsync(1_000);
    await delivery;
    expect(mocks.ptyWrite.mock.calls.map((c) => c[1])).toEqual(['Ship fix', '\r']);
  });

  it('reveals foreground TerminalView ownership before lazy TerminalPane resolves', async () => {
    Reflect.set(window, '__TAURI_INTERNALS__', {});
    const launch = { kind: 'agent' as const, agentId: 'claude', agentName: 'Claude', icon: 'c' };
    function ForegroundScene({ showView }: { showView: boolean }) {
      useTerminalTabRetention([{ threadId: 'th-admit', slotId: 'slot-fg', cwd: '/repo', launch }]);
      return showView ? <TerminalView slotId="slot-fg" title="Claude" threadId="th-admit" cwd="/repo" launch={launch} /> : null;
    }

    await act(async () => { root.render(<ForegroundScene showView />); });
    expect(mocks.ptyCreateAgent).toHaveBeenCalledTimes(1);
    const wireId = terminalOwner.snapshot('th-admit', 'slot-fg')?.wireId;
    expect(wireId).toBeTruthy();

    act(() => { mocks.dataCallbacks.get(wireId!)?.(btoa('early-fg-output\r\n')); });
    expect(terminalScreenText('th-admit', 'slot-fg')).toContain('early-fg-output');

    // Switching tabs before LazyTerminalPane ever resolves preserves the live session.
    await act(async () => { root.render(<ForegroundScene showView={false} />); });
    await expect(confirmTerminalLaunch('th-admit', 'slot-fg', 'Claude')).resolves.toBeUndefined();
  });
});
