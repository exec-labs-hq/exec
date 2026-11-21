import { afterEach, describe, expect, it, vi } from 'vitest';

import { disposeTerminalView } from '../terminalRuntime.js';
import { serializeTerminalScreen, terminalViewRecord } from '../terminalXterm.js';

vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({
  onPtyData: vi.fn(), onPtyExit: vi.fn(), ptyClose: vi.fn(), ptyCloseThread: vi.fn(), ptyCreate: vi.fn(),
  ptyCreateAgent: vi.fn(), ptyCreateAgentSession: vi.fn(), ptyResize: vi.fn(), ptyWrite: vi.fn(),
}));
vi.mock('../../../../platform/tauri/window.js', () => ({ openExternalUrl: vi.fn() }));

const write = (data: string, slot: string) => new Promise<void>((resolve) => {
  terminalViewRecord('ser-thread', slot).term.write(data, resolve);
});
const lines = (slot: string) => {
  const buffer = terminalViewRecord('ser-thread', slot).term.buffer.active;
  return Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)?.translateToString(true) ?? '').filter(Boolean);
};

afterEach(() => {
  disposeTerminalView('ser-thread', 'from');
  disposeTerminalView('ser-thread', 'to');
});

describe('serializeTerminalScreen', () => {
  it('is blank for a terminal this window never drew, or whose position it cannot say', async () => {
    expect(await serializeTerminalScreen('ser-thread', 'never', () => 5)).toEqual({ screen: '', offset: null });
    await write('x', 'from');
    expect(await serializeTerminalScreen('ser-thread', 'from', () => undefined)).toEqual({ screen: '', offset: null });
  });

  it('redraws the same screen and history in a new terminal', async () => {
    await write('$ ls\r\nfile-a  file-b\r\n$ ', 'from');
    const { screen, offset } = await serializeTerminalScreen('ser-thread', 'from', () => 25);
    expect(offset).toBe(25);
    await write(screen, 'to');
    expect(lines('to')).toEqual(lines('from'));
    expect(lines('to')).toContain('file-a  file-b');
  });

  it('reflects output written just before it was asked, not only what xterm had already parsed', async () => {
    const term = terminalViewRecord('ser-thread', 'from').term;
    term.write('queued line\r\n');
    const { screen } = await serializeTerminalScreen('ser-thread', 'from', () => 12);
    await write(screen, 'to');
    expect(lines('to')).toContain('queued line');
  });
});
