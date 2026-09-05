/** One xterm view per worktree-local terminal slot. */
import '@xterm/xterm/css/xterm.css';
import './TerminalPane.css';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';
import {
  onPtyData,
  onPtyExit,
  ptyClose,
  ptyCloseThread,
  ptyCreate,
  ptyResize,
  ptyWrite,
} from '../../shared/ipc.js';
import { TerminalSessionOwner, type TerminalRuntime } from './terminal-sessions.js';

const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const MIN_RESIZE_COLS = 2;
const MIN_RESIZE_ROWS = 1;

interface TerminalViewRecord {
  term: Terminal;
  fit: FitAddon;
  input: { dispose: () => void };
  resize: { dispose: () => void };
}

const views = new Map<string, Map<string, TerminalViewRecord>>();
const listenerCleanup = new Map<string, () => void>();

function disposeView(threadId: string, slotId: string): void {
  const slots = views.get(threadId);
  const record = slots?.get(slotId);
  if (!slots || !record) return;
  record.input.dispose();
  record.resize.dispose();
  record.term.dispose();
  slots.delete(slotId);
  if (slots.size === 0) views.delete(threadId);
}

export const createTerminalSessionId = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `pty:${crypto.randomUUID()}`;
  return `pty:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`;
};

const cssVar = (name: string, fallback: string): string =>
  typeof window === 'undefined' ? fallback : getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function terminalTheme(): ITheme {
  const background = cssVar('--background', 'Canvas');
  const foreground = cssVar('--foreground', 'CanvasText');
  return {
    background, foreground, cursor: foreground, cursorAccent: background,
    selectionBackground: cssVar('--terminal-selection-background', 'Highlight'),
    black: cssVar('--terminal-ansi-black', 'black'), red: cssVar('--terminal-ansi-red', 'red'),
    green: cssVar('--terminal-ansi-green', 'lime'), yellow: cssVar('--terminal-ansi-yellow', 'yellow'),
    blue: cssVar('--terminal-ansi-blue', 'blue'), magenta: cssVar('--terminal-ansi-magenta', 'magenta'),
    cyan: cssVar('--terminal-ansi-cyan', 'cyan'), white: cssVar('--terminal-ansi-white', 'white'),
    brightBlack: cssVar('--terminal-ansi-bright-black', 'gray'), brightRed: cssVar('--terminal-ansi-red', 'red'),
    brightGreen: cssVar('--terminal-ansi-green', 'lime'), brightYellow: cssVar('--terminal-ansi-yellow', 'yellow'),
    brightBlue: cssVar('--terminal-ansi-blue', 'blue'), brightMagenta: cssVar('--terminal-ansi-magenta', 'magenta'),
    brightCyan: cssVar('--terminal-ansi-cyan', 'cyan'), brightWhite: cssVar('--terminal-ansi-bright-white', 'white'),
  };
}

function recordFor(threadId: string, slotId: string): TerminalViewRecord {
  const existing = views.get(threadId)?.get(slotId);
  if (existing) return existing;
  const term = new Terminal({
    fontFamily: '"JetBrains Mono", "Fira Code", Menlo, monospace', fontSize: 13, lineHeight: 1.35,
    cursorBlink: true, theme: terminalTheme(), allowTransparency: false, scrollback: 10000,
    macOptionIsMeta: true, rightClickSelectsWord: true, scrollSensitivity: 1,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const record: TerminalViewRecord = {
    term,
    fit,
    input: term.onData((data) => {
      const wireId = terminalOwner.snapshot(threadId, slotId)?.wireId;
      if (wireId) void ptyWrite(wireId, data);
    }),
    resize: term.onResize(({ cols, rows }) => {
      const wireId = terminalOwner.snapshot(threadId, slotId)?.wireId;
      if (wireId) void ptyResize(wireId, Math.max(MIN_RESIZE_COLS, cols), Math.max(MIN_RESIZE_ROWS, rows));
    }),
  };
  const slots = views.get(threadId) ?? new Map<string, TerminalViewRecord>();
  slots.set(slotId, record);
  views.set(threadId, slots);
  return record;
}

function fit(record: TerminalViewRecord, container: HTMLDivElement): void {
  if (container.clientWidth <= 0 || container.clientHeight <= 0) return;
  try { record.fit.fit(); } catch { /* xterm may be mid-layout transition */ }
}

function dock(record: TerminalViewRecord, container: HTMLDivElement): void {
  if (!record.term.element) record.term.open(container);
  else if (record.term.element.parentElement !== container) container.replaceChildren(record.term.element);
  fit(record, container);
}

function decodeBase64(chunk: string): Uint8Array {
  return Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0));
}

const runtime: TerminalRuntime = {
  async start({ threadId, slotId, cwd, wireId, onData, onExit }): Promise<void> {
    const record = recordFor(threadId, slotId);
    const unlistenData = await onPtyData(wireId, (chunk) => onData(decodeBase64(chunk)));
    const unlistenExit = await onPtyExit(wireId, () => {
      listenerCleanup.get(wireId)?.();
      listenerCleanup.delete(wireId);
      onExit();
    });
    listenerCleanup.set(wireId, () => { unlistenData(); unlistenExit(); });
    try {
      await ptyCreate(wireId, threadId, cwd, Math.max(MIN_RESIZE_COLS, record.term.cols), Math.max(MIN_RESIZE_ROWS, record.term.rows));
    } catch (error) {
      listenerCleanup.get(wireId)?.();
      listenerCleanup.delete(wireId);
      throw error;
    }
  },
  async close(wireId: string): Promise<void> {
    try { await ptyClose(wireId); } finally {
      listenerCleanup.get(wireId)?.();
      listenerCleanup.delete(wireId);
    }
  },
};

export const terminalOwner = new TerminalSessionOwner(
  runtime,
  createTerminalSessionId,
  () => undefined,
  disposeView,
);

export async function closeTerminalThread(threadId: string): Promise<void> {
  await terminalOwner.closeThread(threadId);
  await ptyCloseThread(threadId);
}

export interface TerminalPaneProps {
  slotId: string;
  threadId: string;
  cwd: string;
  active?: boolean;
  bottomGutter?: string;
}

export function TerminalPane({ slotId, threadId, cwd, active = true, bottomGutter = '0px' }: TerminalPaneProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const shellStyle = { '--exec-terminal-bottom-gutter': bottomGutter } as CSSProperties;

  useEffect(() => {
    if (!IS_TAURI || !containerRef.current) return;
    const container = containerRef.current;
    const record = recordFor(threadId, slotId);
    terminalOwner.retain(threadId, slotId, cwd);
    terminalOwner.setDataHandler(threadId, slotId, cwd, (data) => record.term.write(data));
    record.term.options.theme = terminalTheme();
    dock(record, container);
    const themeObserver = new MutationObserver(() => { record.term.options.theme = terminalTheme(); });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (active) void terminalOwner.reveal(threadId, slotId, cwd);
    const observer = new ResizeObserver(() => { if (active) fit(record, container); });
    observer.observe(container);
    return () => {
      observer.disconnect();
      themeObserver.disconnect();
      terminalOwner.release(threadId, slotId);
    };
  }, [slotId, threadId]);

  useLayoutEffect(() => {
    if (!active || !IS_TAURI || !containerRef.current) return;
    const record = recordFor(threadId, slotId);
    requestAnimationFrame(() => {
      if (!containerRef.current) return;
      fit(record, containerRef.current);
      record.term.focus();
      void terminalOwner.reveal(threadId, slotId, cwd);
    });
  }, [active, slotId, threadId]);

  if (!IS_TAURI) return <div data-terminal-pane={slotId} className="flex h-full items-start bg-background px-4 py-3 font-mono text-[12.5px] leading-relaxed">Terminal</div>;
  return <div data-terminal-pane={slotId} className="exec-terminal-shell h-full w-full overflow-hidden" style={shellStyle}><div ref={containerRef} className="h-full w-full overflow-hidden" /></div>;
}
