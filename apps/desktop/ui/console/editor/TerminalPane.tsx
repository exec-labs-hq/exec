/**
 * TerminalPane docks one native-feeling xterm.js instance into a React surface.
 *
 * A terminal session has exactly one xterm instance and one Rust PTY. Expanding
 * a terminal moves that instance from the right panel to the center panel; it
 * never mirrors the same shell in two visible places. This preserves scrollback,
 * cursor state, and shell state while avoiding duplicated echo while typing.
 */
import '@xterm/xterm/css/xterm.css';
import './TerminalPane.css';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';
import {
  onPtyData,
  onPtyExit,
  ptyClose,
  ptyCreate,
  ptyResize,
  ptyWrite,
  type PtyExitPayload,
} from '../../shared/ipc.js';
import type { ServiceError } from '../../shared/operations.js';

const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const MIN_RESIZE_COLS = 2;
const MIN_RESIZE_ROWS = 1;
const CLOSE_GRACE_MS = 250;

// ---------------------------------------------------------------------------
// xterm.js theme - mirrors the app's CSS design tokens.
// ---------------------------------------------------------------------------

const TERMINAL_FALLBACK_BACKGROUND = 'Canvas';
const TERMINAL_FALLBACK_FOREGROUND = 'CanvasText';

const cssVar = (name: string, fallback: string): string => {
  if (typeof window === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
};

function terminalTheme(): ITheme {
  const background = cssVar('--background', TERMINAL_FALLBACK_BACKGROUND);
  const foreground = cssVar('--foreground', TERMINAL_FALLBACK_FOREGROUND);
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: cssVar('--terminal-selection-background', 'Highlight'),
    black: cssVar('--terminal-ansi-black', 'black'),
    red: cssVar('--terminal-ansi-red', 'red'),
    green: cssVar('--terminal-ansi-green', 'lime'),
    yellow: cssVar('--terminal-ansi-yellow', 'yellow'),
    blue: cssVar('--terminal-ansi-blue', 'blue'),
    magenta: cssVar('--terminal-ansi-magenta', 'magenta'),
    cyan: cssVar('--terminal-ansi-cyan', 'cyan'),
    white: cssVar('--terminal-ansi-white', 'white'),
    brightBlack: cssVar('--terminal-ansi-bright-black', 'gray'),
    brightRed: cssVar('--terminal-ansi-red', 'red'),
    brightGreen: cssVar('--terminal-ansi-green', 'lime'),
    brightYellow: cssVar('--terminal-ansi-yellow', 'yellow'),
    brightBlue: cssVar('--terminal-ansi-blue', 'blue'),
    brightMagenta: cssVar('--terminal-ansi-magenta', 'magenta'),
    brightCyan: cssVar('--terminal-ansi-cyan', 'cyan'),
    brightWhite: cssVar('--terminal-ansi-bright-white', 'white'),
  };
}

// ---------------------------------------------------------------------------
// Shared PTY session registry
// ---------------------------------------------------------------------------

interface ManagedTerminalSession {
  id: string;
  /** Immutable owner of this PTY and its stored worktree cwd. */
  threadId: string;
  refs: number;
  term: Terminal;
  fit: FitAddon;
  started: boolean;
  closed: boolean;
  startPromise: Promise<void> | null;
  unlistenData: (() => void) | null;
  unlistenExit: (() => void) | null;
  inputDisposable: { dispose: () => void } | null;
  resizeDisposable: { dispose: () => void } | null;
  closeTimer: ReturnType<typeof setTimeout> | null;
  writeQueue: Uint8Array[];
  writeScheduled: boolean;
}

const sessions = new Map<string, ManagedTerminalSession>();

export const createTerminalSessionId = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `pty:${crypto.randomUUID()}`;
  return `pty:${Date.now().toString(36)}:${Math.random().toString(36).slice(2)}`;
};

const decodeBase64 = (chunk: string): Uint8Array =>
  Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0));

const userMessage = (error: unknown): string => {
  const maybe = error as Partial<ServiceError> | undefined;
  if (maybe && typeof maybe.message === 'string' && maybe.message.trim()) return maybe.message;
  if (error instanceof Error && error.message) return error.message;
  return 'The terminal could not be started.';
};

const terminalNotice = (message: string): Uint8Array =>
  new TextEncoder().encode(`\r\n\x1b[31m[terminal] ${message}\x1b[0m\r\n`);

const terminalMutedNotice = (message: string): Uint8Array =>
  new TextEncoder().encode(`\r\n\x1b[90m[terminal] ${message}\x1b[0m\r\n`);

function terminalOptions(): ConstructorParameters<typeof Terminal>[0] {
  return {
    fontFamily: '"JetBrains Mono", "Fira Code", Menlo, monospace',
    fontSize: 13,
    lineHeight: 1.35,
    cursorBlink: true,
    theme: terminalTheme(),
    allowTransparency: false,
    scrollback: 10000,
    macOptionIsMeta: true,
    rightClickSelectsWord: true,
    scrollSensitivity: 1,
  };
}

function queueWrite(session: ManagedTerminalSession, bytes: Uint8Array): void {
  session.writeQueue.push(bytes);
  if (session.writeScheduled) return;
  session.writeScheduled = true;
  requestAnimationFrame(() => {
    session.writeScheduled = false;
    const chunks = session.writeQueue.splice(0);
    for (const chunk of chunks) session.term.write(chunk);
  });
}

function fitSession(session: ManagedTerminalSession, container: HTMLDivElement): void {
  if (container.clientWidth <= 0 || container.clientHeight <= 0) return;
  try {
    session.fit.fit();
  } catch {
    // xterm can throw while CSS transitions are settling. The next observer tick
    // or active-state pass retries with real dimensions.
  }
}

function cleanupListeners(session: ManagedTerminalSession): void {
  session.unlistenData?.();
  session.unlistenExit?.();
  session.inputDisposable?.dispose();
  session.resizeDisposable?.dispose();
  session.unlistenData = null;
  session.unlistenExit = null;
  session.inputDisposable = null;
  session.resizeDisposable = null;
}

function disposeSession(session: ManagedTerminalSession, closePty: boolean): void {
  if (session.closeTimer) clearTimeout(session.closeTimer);
  session.closeTimer = null;
  session.closed = true;
  cleanupListeners(session);
  sessions.delete(session.id);
  if (closePty && session.started) void ptyClose(session.id);
  session.term.dispose();
}

export function closeTerminalSession(id: string): void {
  const session = sessions.get(id);
  if (!session) return;
  if (session.closeTimer) clearTimeout(session.closeTimer);
  session.closeTimer = null;
  session.closed = true;
  cleanupListeners(session);
  if (session.started) void ptyClose(session.id);
  session.started = false;
  if (session.refs === 0) {
    disposeSession(session, false);
    return;
  }
  queueWrite(session, terminalMutedNotice('process closed'));
}

function getSession(id: string, threadId: string): ManagedTerminalSession {
  const existing = sessions.get(id);
  if (existing) {
    if (existing.threadId !== threadId) {
      closeTerminalSession(id);
      throw new Error('A terminal cannot be reused by another thread.');
    }
    if (existing.closeTimer) {
      clearTimeout(existing.closeTimer);
      existing.closeTimer = null;
    }
    return existing;
  }

  const term = new Terminal(terminalOptions());
  const fit = new FitAddon();
  term.loadAddon(fit);

  const session: ManagedTerminalSession = {
    id,
    threadId,
    refs: 0,
    term,
    fit,
    started: false,
    closed: false,
    startPromise: null,
    unlistenData: null,
    unlistenExit: null,
    inputDisposable: null,
    resizeDisposable: null,
    closeTimer: null,
    writeQueue: [],
    writeScheduled: false,
  };

  session.inputDisposable = term.onData((data) => {
    if (!session.closed) void ptyWrite(session.id, data);
  });
  session.resizeDisposable = term.onResize(({ cols, rows }) => {
    if (!session.closed && session.started) {
      void ptyResize(
        session.id,
        Math.max(MIN_RESIZE_COLS, cols),
        Math.max(MIN_RESIZE_ROWS, rows),
      );
    }
  });

  sessions.set(id, session);
  return session;
}

async function ensureStarted(
  session: ManagedTerminalSession,
  cols: number,
  rows: number,
): Promise<void> {
  if (session.startPromise) return session.startPromise;

  session.startPromise = (async () => {
    try {
      const unlistenData = await onPtyData(session.id, (base64Chunk) => {
        if (session.closed) return;
        queueWrite(session, decodeBase64(base64Chunk));
      });
      if (session.closed) {
        unlistenData();
        return;
      }
      session.unlistenData = unlistenData;

      const unlistenExit = await onPtyExit(session.id, (_payload: PtyExitPayload) => {
        if (session.closed) return;
        session.closed = true;
        queueWrite(session, terminalMutedNotice('process exited'));
      });
      if (session.closed) {
        unlistenExit();
        return;
      }
      session.unlistenExit = unlistenExit;

      await ptyCreate(session.id, session.threadId, Math.max(MIN_RESIZE_COLS, cols), Math.max(MIN_RESIZE_ROWS, rows));
      session.started = true;
      if (session.closed) void ptyClose(session.id);
    } catch (error) {
      session.closed = true;
      queueWrite(session, terminalNotice(userMessage(error)));
      cleanupListeners(session);
    }
  })();

  return session.startPromise;
}

function dockSession(session: ManagedTerminalSession, container: HTMLDivElement): void {
  if (!session.term.element) {
    session.term.open(container);
  } else if (session.term.element.parentElement !== container) {
    container.replaceChildren(session.term.element);
  }
  fitSession(session, container);
}

function attachTerminal(id: string, threadId: string, container: HTMLDivElement): () => void {
  const session = getSession(id, threadId);
  session.refs += 1;
  dockSession(session, container);
  if (!session.closed) void ensureStarted(session, session.term.cols, session.term.rows);

  return () => {
    session.refs = Math.max(0, session.refs - 1);
    if (session.refs !== 0) return;
    if (session.closed) {
      disposeSession(session, false);
      return;
    }
    session.closeTimer = setTimeout(() => {
      if (session.refs === 0) disposeSession(session, true);
    }, CLOSE_GRACE_MS);
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface TerminalPaneProps {
  /** Stable PTY session id. Reusing this id moves the same shell/view. */
  sessionId: string;
  /** The only thread allowed to own this terminal session. */
  threadId: string;
  /** True when the pane is visible and should fit/focus its terminal. */
  active?: boolean;
  /** Bottom clearance inside xterm itself. FitAddon subtracts this padding. */
  bottomGutter?: string;
}

export function TerminalPane({
  sessionId,
  threadId,
  active = true,
  bottomGutter = '0px',
}: TerminalPaneProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<ManagedTerminalSession | null>(null);
  const detachRef = useRef<(() => void) | null>(null);
  const shellStyle = { '--exec-terminal-bottom-gutter': bottomGutter } as CSSProperties;

  const fitIfVisible = (): void => {
    const container = containerRef.current;
    const session = sessionRef.current;
    if (!container || !session) return;
    fitSession(session, container);
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!IS_TAURI) return;

    const session = getSession(sessionId, threadId);
    const applyTheme = (): void => {
      session.term.options.theme = terminalTheme();
    };
    applyTheme();
    const themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    sessionRef.current = session;
    detachRef.current = attachTerminal(sessionId, threadId, container);
    if (active) requestAnimationFrame(() => {
      fitIfVisible();
      session.term.focus();
    });

    let resizePending = false;
    const observer = new ResizeObserver(() => {
      if (resizePending) return;
      resizePending = true;
      requestAnimationFrame(() => {
        resizePending = false;
        if (active) fitIfVisible();
      });
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      themeObserver.disconnect();
      detachRef.current?.();
      detachRef.current = null;
      sessionRef.current = null;
    };
  }, [sessionId, threadId]);

  useLayoutEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => {
      fitIfVisible();
      sessionRef.current?.term.focus();
    });
  }, [active]);

  if (!IS_TAURI) {
    return (
      <div className="flex h-full items-start bg-background px-4 py-3 font-mono text-[12.5px] leading-relaxed">
        <div>
          <span style={{ color: 'var(--terminal-ansi-green)' }}>→</span>{' '}
          <span style={{ color: 'var(--terminal-ansi-blue)' }}>Thread terminal</span>{' '}
          <span className="inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse bg-white/70" />
        </div>
      </div>
    );
  }

  return (
    <div className="exec-terminal-shell h-full w-full overflow-hidden" style={shellStyle}>
      <div ref={containerRef} className="h-full w-full overflow-hidden" />
    </div>
  );
}
