import { describe, expect, it, vi } from 'vitest';
import { TERMINAL_SUBMIT_KEY, terminalPromptKeystrokes } from '../../model/prompt.js';
import { deliverTerminalPrompt, sendTerminalPrompt } from '../terminalPromptDelivery.js';

const mocks = vi.hoisted(() => ({
  ptyWrite: vi.fn().mockResolvedValue(undefined),
  ptyWriteAgentPrompt: vi.fn().mockResolvedValue(undefined),
  sessionSnapshot: { state: 'live', wireId: 'wire_123' },
  outputProgress: { bytes: 100, at: Date.now() },
}));

vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({
  ptyWrite: mocks.ptyWrite,
  ptyWriteAgentPrompt: mocks.ptyWriteAgentPrompt,
}));

vi.mock('../terminalRuntime.js', () => ({
  terminalOwner: {
    snapshot: () => mocks.sessionSnapshot,
    subscribe: () => () => undefined,
    outputProgress: () => mocks.outputProgress,
  },
  terminalScreenText: () => '',
}));

describe('terminalPromptDelivery submit: false prefill behavior', () => {
  it('delivers keystrokes without submitting when submit is false', async () => {
    mocks.ptyWrite.mockClear();

    const writeFn = vi.fn().mockImplementation(async (wireId: string) => {
      await mocks.ptyWrite(wireId, 'prefilled command text');
    });

    await deliverTerminalPrompt('thread_1', 'slot_1', 'Claude', writeFn, false);

    expect(writeFn).toHaveBeenCalledWith('wire_123');
    expect(mocks.ptyWrite).toHaveBeenCalledWith('wire_123', 'prefilled command text');
    // Crucial check: TERMINAL_SUBMIT_KEY ('\r') is NEVER written to the PTY
    expect(mocks.ptyWrite).not.toHaveBeenCalledWith('wire_123', TERMINAL_SUBMIT_KEY);
  });

  it('delivers keystrokes and submits when submit is true', async () => {
    mocks.ptyWrite.mockClear();

    mocks.outputProgress = { bytes: 100, at: Date.now() };

    const writeFn = vi.fn().mockImplementation(async (wireId: string) => {
      await mocks.ptyWrite(wireId, 'submitted command text');
      // Terminal produces output after receiving keystrokes
      mocks.outputProgress = { bytes: 300, at: Date.now() };
    });

    await deliverTerminalPrompt('thread_1', 'slot_1', 'Claude', writeFn, true);

    expect(writeFn).toHaveBeenCalledWith('wire_123');
    expect(mocks.ptyWrite).toHaveBeenCalledWith('wire_123', 'submitted command text');
    expect(mocks.ptyWrite).toHaveBeenCalledWith('wire_123', TERMINAL_SUBMIT_KEY);
  });

  it('flattens multi-line continuation prompt text to prevent premature Enter submission', async () => {
    const multiline = 'First line\nSecond line\r\nThird line';
    const keystrokes = terminalPromptKeystrokes(multiline);

    expect(keystrokes).toBe('First line Second line Third line');
    expect(keystrokes).not.toContain('\n');
    expect(keystrokes).not.toContain('\r');
  });

  it('sendTerminalPrompt forwards submit flag to deliverTerminalPrompt', async () => {
    mocks.ptyWrite.mockClear();

    await sendTerminalPrompt('thread_1', 'slot_1', 'Claude', 'my prompt text', false);

    expect(mocks.ptyWrite).toHaveBeenCalledWith('wire_123', 'my prompt text');
    expect(mocks.ptyWrite).not.toHaveBeenCalledWith('wire_123', TERMINAL_SUBMIT_KEY);
  });
});
