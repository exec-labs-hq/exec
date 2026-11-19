import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearTerminalLinkHandler,
  disposeTerminalView,
  setTerminalLinkHandler,
  terminalScreenText,
  writeOrBufferTerminalOutput,
} from '../terminalRuntime.js';
import { terminalViewRecord } from '../terminalXterm.js';

vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  ptyClose: vi.fn(),
  ptyCloseThread: vi.fn(),
  ptyCreate: vi.fn(),
  ptyCreateAgent: vi.fn(),
  ptyCreateAgentSession: vi.fn(),
  ptyResize: vi.fn(),
  ptyWrite: vi.fn(),
}));

const mockOpenExternalUrl = vi.fn();
vi.mock('../../../../platform/tauri/window.js', () => ({
  openExternalUrl: (url: string) => mockOpenExternalUrl(url),
}));

describe('terminal link provider', () => {
  afterEach(() => {
    disposeTerminalView('test-thread-links', 'test-slot-1');
    disposeTerminalView('test-thread-links', 'test-slot-drain');
  });

  it('drains pre-xterm buffered chunks into real xterm Terminal in FIFO order on terminalViewRecord creation', async () => {
    const encoder = new TextEncoder();
    writeOrBufferTerminalOutput('test-thread-links', 'test-slot-drain', encoder.encode('first line\r\n'));
    writeOrBufferTerminalOutput('test-thread-links', 'test-slot-drain', encoder.encode('second line\r\n'));

    const record = terminalViewRecord('test-thread-links', 'test-slot-drain');
    await new Promise<void>((resolve) => {
      record.term.write('third line\r\n', resolve);
    });

    expect(terminalScreenText('test-thread-links', 'test-slot-drain')).toBe('first line\nsecond line\nthird line');
  });

  it('detects links and triggers the terminal link handler on activation', async () => {
    const threadId = 'test-thread-links';
    const slotId = 'test-slot-1';
    const record = terminalViewRecord(threadId, slotId);

    const onOpen = vi.fn();
    setTerminalLinkHandler(threadId, slotId, onOpen);

    await new Promise<void>((resolve) => {
      record.term.write('Listening on http://localhost:3000 now\r\n', resolve);
    });

    // Query the registered link provider
    let matchedLinks: unknown[] | undefined;
    const core = (record.term as unknown as { _core: { _linkProviderService: { linkProviders: Array<{ provideLinks: Function }> } } })._core;
    const providers = core._linkProviderService.linkProviders.filter((p) => typeof p.provideLinks === 'function');
    const provider = providers[providers.length - 1];

    expect(provider).toBeDefined();

    provider!.provideLinks(1, (links: unknown[] | undefined) => {
      matchedLinks = links;
    });

    expect(matchedLinks).toBeDefined();
    expect(matchedLinks).toHaveLength(1);

    const link = matchedLinks![0] as {
      text: string;
      range: { start: { x: number; y: number }; end: { x: number; y: number } };
      activate: (event: MouseEvent, text: string) => void;
    };

    expect(link.text).toBe('http://localhost:3000');
    expect(link.range.start.y).toBe(1);

    link.activate({} as MouseEvent, link.text);
    expect(onOpen).toHaveBeenCalledWith('http://localhost:3000');
    expect(mockOpenExternalUrl).not.toHaveBeenCalled();

    clearTerminalLinkHandler(threadId, slotId);

    link.activate({} as MouseEvent, link.text);
    expect(mockOpenExternalUrl).toHaveBeenCalledWith('http://localhost:3000');
  });
});
