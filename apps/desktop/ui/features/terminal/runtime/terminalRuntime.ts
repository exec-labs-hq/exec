import '@xterm/xterm/css/xterm.css';

import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ILink, type ITheme } from '@xterm/xterm';

import { openExternalUrl } from '../../../platform/tauri/window.js';

import {
  onPtyData,
  onPtyExit,
  ptyClose,
  ptyCloseThread,
  ptyCreate,
  ptyCreateAgent,
  ptyCreateAgentSession,
  ptyResize,
  ptyWrite,
} from '../../../platform/tauri/terminal/pty.js';
import { TerminalSessionOwner } from './session-owner/TerminalSessionOwner.js';
import type { TerminalRuntime } from './session-owner/contracts.js';

export const isTauriTerminalRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const MIN_RESIZE_COLS = 2;
const MIN_RESIZE_ROWS = 1;

interface TerminalViewRecord {
  term: Terminal;
  fit: FitAddon;
  input: { dispose: () => void };
  resize: { dispose: () => void };
  linkProvider: { dispose: () => void };
}

const views = new Map<string, Map<string, TerminalViewRecord>>();
const listenerCleanup = new Map<string, () => void>();
const linkHandlers = new Map<string, (url: string) => void>();

export function setTerminalLinkHandler(threadId: string, slotId: string, handler: (url: string) => void): void {
  linkHandlers.set(`${threadId}:${slotId}`, handler);
}

export function clearTerminalLinkHandler(threadId: string, slotId: string): void {
  linkHandlers.delete(`${threadId}:${slotId}`);
}

const cssVar = (name: string, fallback: string): string =>
  typeof window === 'undefined' ? fallback : getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

export function terminalTheme(): ITheme {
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

export function terminalViewRecord(threadId: string, slotId: string): TerminalViewRecord {
  const existing = views.get(threadId)?.get(slotId);
  if (existing) return existing;
  const term = new Terminal({
    fontFamily: '"JetBrains Mono", "Fira Code", Menlo, monospace', fontSize: 13, lineHeight: 1.35,
    cursorBlink: true, theme: terminalTheme(), allowTransparency: false, scrollback: 10000,
    macOptionIsMeta: true, rightClickSelectsWord: true, scrollSensitivity: 1,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const linkProvider = term.registerLinkProvider({
    provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void): void {
      const line = term.buffer.active.getLine(bufferLineNumber - 1);
      if (!line) {
        callback(undefined);
        return;
      }
      const lineText = line.translateToString(true);
      const urlRegex = /(?:https?:\/\/|www\.)[^\s<>"'()[\]]+/gi;
      const links: ILink[] = [];
      let match: RegExpExecArray | null;
      while ((match = urlRegex.exec(lineText)) !== null) {
        const rawUrl = match[0];
        const normalizedUrl = rawUrl.startsWith('www.') ? `https://${rawUrl}` : rawUrl;
        const startX = match.index + 1;
        const endX = match.index + rawUrl.length;
        links.push({
          range: {
            start: { x: startX, y: bufferLineNumber },
            end: { x: endX, y: bufferLineNumber },
          },
          text: normalizedUrl,
          decorations: { pointerCursor: true, underline: true },
          activate(_event: MouseEvent, text: string) {
            const handler = linkHandlers.get(`${threadId}:${slotId}`);
            if (handler) handler(text);
            else void openExternalUrl(text);
          },
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  });
  const record: TerminalViewRecord = {
    term,
    fit,
    linkProvider,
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

/** Text of the visible viewport only, so dismissed dialogs in scrollback never count. */
export function terminalScreenText(threadId: string, slotId: string): string {
  const term = views.get(threadId)?.get(slotId)?.term;
  if (!term) return '';
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let row = buffer.baseY; row < buffer.baseY + term.rows; row += 1) {
    const text = buffer.getLine(row)?.translateToString(true);
    if (text) lines.push(text);
  }
  return lines.join('\n');
}

export function fitTerminalView(record: TerminalViewRecord, container: HTMLDivElement): void {
  if (container.clientWidth <= 0 || container.clientHeight <= 0) return;
  try { record.fit.fit(); } catch { /* xterm may be mid-layout transition */ }
}

export function dockTerminalView(record: TerminalViewRecord, container: HTMLDivElement): void {
  if (!record.term.element) record.term.open(container);
  else if (record.term.element.parentElement !== container) container.replaceChildren(record.term.element);
  fitTerminalView(record, container);
}

function disposeTerminalView(threadId: string, slotId: string): void {
  const slots = views.get(threadId);
  const record = slots?.get(slotId);
  if (!slots || !record) return;
  record.input.dispose();
  record.resize.dispose();
  record.linkProvider.dispose();
  record.term.dispose();
  linkHandlers.delete(`${threadId}:${slotId}`);
  slots.delete(slotId);
  if (slots.size === 0) views.delete(threadId);
}

function decodeBase64(chunk: string): Uint8Array {
  return Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0));
}

const runtime: TerminalRuntime = {
  async start({ threadId, slotId, cwd, launch, wireId, onData, onExit }): Promise<void> {
    const record = terminalViewRecord(threadId, slotId);
    const unlistenData = await onPtyData(wireId, (chunk) => onData(decodeBase64(chunk)));
    const unlistenExit = await onPtyExit(wireId, () => {
      listenerCleanup.get(wireId)?.();
      listenerCleanup.delete(wireId);
      onExit();
    });
    listenerCleanup.set(wireId, () => { unlistenData(); unlistenExit(); });
    const cols = Math.max(MIN_RESIZE_COLS, record.term.cols);
    const rows = Math.max(MIN_RESIZE_ROWS, record.term.rows);
    try {
      if (launch.kind === 'agent') await ptyCreateAgent(wireId, threadId, launch.agentId, cols, rows, launch.prompt ?? null);
      else if (launch.kind === 'agent-session') await ptyCreateAgentSession(wireId, launch.ticketId, cols, rows);
      else if (launch.kind === 'worker') {
        await ptyResize(wireId, cols, rows);
      }
      else await ptyCreate(wireId, threadId, cwd, cols, rows);
    } catch (error) {
      listenerCleanup.get(wireId)?.();
      listenerCleanup.delete(wireId);
      throw error;
    }
  },
  async close(wireId: string, how = 'terminate'): Promise<void> {
    try { if (how === 'terminate') await ptyClose(wireId); } finally {
      listenerCleanup.get(wireId)?.();
      listenerCleanup.delete(wireId);
    }
  },
};

export const createTerminalSessionId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? `pty:${crypto.randomUUID()}`
    : `pty:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`;

export const terminalOwner = new TerminalSessionOwner(runtime, createTerminalSessionId, () => undefined, disposeTerminalView);

export function suspendTerminalThread(threadId: string): () => void {
  return terminalOwner.suspendThread(threadId);
}

export async function closeTerminalThread(threadId: string): Promise<void> {
  await terminalOwner.closeThread(threadId);
  await ptyCloseThread(threadId);
}
