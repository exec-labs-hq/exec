import '@xterm/xterm/css/xterm.css';

import { FitAddon } from '@xterm/addon-fit';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Terminal, type ILink, type ITheme } from '@xterm/xterm';

import { showErrorToast } from '../../../components/toast.js';
import { ptyResize, ptyWrite } from '../../../platform/tauri/terminal/pty.js';
import { openExternalUrl } from '../../../platform/tauri/window.js';
import {
  flushPendingTerminalOutput,
  linkHandlers,
  MIN_RESIZE_COLS,
  MIN_RESIZE_ROWS,
  terminalOwner,
  views,
  type TerminalViewEntry,
} from './terminalRuntime.js';

export interface TerminalViewRecord extends TerminalViewEntry {
  term: Terminal;
  fit: FitAddon;
  serialize: SerializeAddon;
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

function guardPtyCall(call: () => unknown, onError?: () => void): void {
  try {
    void Promise.resolve(call()).catch(() => onError?.());
  } catch {
    onError?.();
  }
}

export function terminalViewRecord(threadId: string, slotId: string): TerminalViewRecord {
  const existing = views.get(threadId)?.get(slotId) as TerminalViewRecord | undefined;
  if (existing) return existing;
  const term = new Terminal({
    fontFamily: '"JetBrains Mono", "Fira Code", Menlo, monospace', fontSize: 13, lineHeight: 1.35,
    cursorBlink: true, theme: terminalTheme(), allowTransparency: false, scrollback: 10000,
    macOptionIsMeta: true, rightClickSelectsWord: true, scrollSensitivity: 1,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const serialize = new SerializeAddon();
  term.loadAddon(serialize);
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
            else guardPtyCall(() => openExternalUrl(text), () => {
              showErrorToast("Couldn't open link in your browser. Try again.", 'terminal:open-url');
            });
          },
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  });
  const record: TerminalViewRecord = {
    term,
    fit,
    serialize,
    linkProvider,
    input: term.onData((data) => {
      const wireId = terminalOwner.snapshot(threadId, slotId)?.wireId;
      if (wireId) guardPtyCall(() => ptyWrite(wireId, data));
    }),
    resize: term.onResize(({ cols, rows }) => {
      const wireId = terminalOwner.snapshot(threadId, slotId)?.wireId;
      if (wireId) guardPtyCall(() => ptyResize(wireId, Math.max(MIN_RESIZE_COLS, cols), Math.max(MIN_RESIZE_ROWS, rows)));
    }),
  };
  const slots = views.get(threadId) ?? new Map<string, TerminalViewEntry>();
  slots.set(slotId, record);
  views.set(threadId, slots);
  flushPendingTerminalOutput(threadId, slotId, term);
  return record;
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

/** Rows of history that travel with a terminal into another window. */
const HANDOFF_SCROLLBACK_ROWS = 500;
/** A handed-over screen is stored whole in the browser, so it is capped rather than cut mid-sequence. */
const HANDOFF_MAX_CHARS = 262_144;

/** A screen as escape sequences that redraw it, and how much output it holds. */
export interface TerminalScreen {
  readonly screen: string;
  /** Bytes of the terminal's output the screen reflects, or null when it is blank or cannot say. */
  readonly offset: number | null;
}

const BLANK_SCREEN: TerminalScreen = { screen: '', offset: null };

/**
 * The screen and recent history as escape sequences that redraw it in a new xterm, with the stream
 * position it reflects. `readOffset` is read in the same tick the parser is asked to catch up, so
 * the position is exactly what has been given to xterm; output arriving meanwhile queues behind it.
 * Blank when this window never drew the terminal.
 */
export async function serializeTerminalScreen(
  threadId: string,
  slotId: string,
  readOffset: () => number | undefined,
): Promise<TerminalScreen> {
  const record = views.get(threadId)?.get(slotId) as TerminalViewRecord | undefined;
  const offset = readOffset();
  if (!record || offset === undefined) return BLANK_SCREEN;
  // xterm parses writes later; an empty write is answered only once everything before it is parsed.
  await new Promise<void>((resolve) => record.term.write('', resolve));
  const withHistory = record.serialize.serialize({ scrollback: HANDOFF_SCROLLBACK_ROWS });
  const screen = withHistory.length <= HANDOFF_MAX_CHARS ? withHistory : record.serialize.serialize({ scrollback: 0 });
  return { screen, offset };
}
