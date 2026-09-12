/** One xterm view per worktree-local terminal slot. */
import '@xterm/xterm/css/xterm.css';
import './TerminalPane.css';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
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
  ptyWriteAgentPrompt,
} from '../../shared/ipc.js';
import {
  TerminalSessionOwner,
  type TerminalLaunch,
  type TerminalRuntime,
  type TerminalSessionSnapshot,
} from './terminal-sessions.js';
import { TERMINAL_SUBMIT_KEY, terminalPromptKeystrokes } from '../terminal-prompt.js';
import {
  inputReadiness,
  PROMPT_ECHO_TIMEOUT_MS,
  PROMPT_POLL_MS,
  PROMPT_START_TIMEOUT_MS,
  PROMPT_SUBMIT_DELAY_MS,
} from './terminal-delivery.js';

const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const MIN_RESIZE_COLS = 2;
const MIN_RESIZE_ROWS = 1;

// Every timing rule for prompt delivery, and the readiness decision itself,
// lives in `terminal-delivery.ts`.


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
  async start({ threadId, slotId, cwd, launch, wireId, onData, onExit }): Promise<void> {
    const record = recordFor(threadId, slotId);
    // Subscribe before asking native to spawn. The reverse order loses the
    // first bytes, which for an agent TUI is its entire opening frame.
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
      // The two calls differ in exactly one way that matters: the shell path
      // sends a directory, the agent path sends only an id and lets native
      // decide everything else.
      if (launch.kind === 'agent') {
        await ptyCreateAgent(wireId, threadId, launch.agentId, cols, rows, launch.prompt ?? null);
      } else if (launch.kind === 'agent-session') {
        await ptyCreateAgentSession(wireId, launch.ticketId, cols, rows);
      } else {
        await ptyCreate(wireId, threadId, cwd, cols, rows);
      }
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

/**
 * Watch one session's lifecycle state for display.
 *
 * Driven by the owner's transition signal rather than a timer, so a process
 * exiting repaints immediately. That matters beyond polish: the stopped state
 * carries an `aria-live` announcement and the actions a keyboard user needs, and
 * neither should wait on a poll interval to appear.
 *
 * The chrome around a terminal reads the same owner that runs the process, so
 * there is never a second opinion about whether a terminal is alive.
 */
export function useTerminalSessionState(
  threadId: string,
  slotId: string,
): TerminalSessionSnapshot | null {
  // `snapshot` builds a fresh object per call, so it cannot be handed to
  // useSyncExternalStore directly: React compares by identity and would see an
  // infinite stream of changes. Cache it and return the same reference until a
  // field the view actually renders has moved.
  const cached = useRef<TerminalSessionSnapshot | null>(null);

  const subscribe = useCallback(
    (onChange: () => void) => (IS_TAURI ? terminalOwner.subscribe(onChange) : () => {}),
    [],
  );

  const read = useCallback((): TerminalSessionSnapshot | null => {
    const next = IS_TAURI ? terminalOwner.snapshot(threadId, slotId) : null;
    const previous = cached.current;
    if (previous === null && next === null) return null;
    if (
      previous !== null &&
      next !== null &&
      previous.threadId === next.threadId &&
      previous.slotId === next.slotId &&
      previous.state === next.state &&
      previous.generation === next.generation &&
      previous.lastFailure === next.lastFailure
    ) {
      return previous;
    }
    cached.current = next;
    return next;
  }, [threadId, slotId]);

  return useSyncExternalStore(subscribe, read, read);
}

export function restartTerminalSession(threadId: string, slotId: string): void {
  void terminalOwner.restart(threadId, slotId);
}

/** The live wire for a session, or null while it is not running. */
function liveWireId(threadId: string, slotId: string): string | null {
  const session = terminalOwner.snapshot(threadId, slotId);
  return session?.state === 'live' ? session.wireId : null;
}

/**
 * Wait, bounded, for a session to be live.
 *
 * Driven by the owner's transition signal rather than a poll, so a terminal
 * that comes up quickly is written to immediately. A session that stops while
 * we are waiting resolves as not live: it has already reached an outcome, and
 * waiting out the timeout would only delay saying so.
 */
function whenTerminalLive(threadId: string, slotId: string): Promise<string | null> {
  const immediate = liveWireId(threadId, slotId);
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let settled = false;
    const settle = (wireId: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(wireId);
    };
    const timer = setTimeout(() => settle(null), PROMPT_START_TIMEOUT_MS);
    const unsubscribe = terminalOwner.subscribe(() => {
      const wireId = liveWireId(threadId, slotId);
      if (wireId) settle(wireId);
      else if (terminalOwner.snapshot(threadId, slotId)?.state === 'closed') settle(null);
    });
  });
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait until the program is reading the keyboard, so it can be typed into.
 *
 * Bounded three ways - by the program going quiet, by it drawing for long
 * enough, and by the ceiling on a program that prints nothing at all - and by
 * the session staying alive throughout.
 */
async function whenReadyForInput(
  threadId: string,
  slotId: string,
  wireId: string,
): Promise<'ready' | 'silent' | 'gone'> {
  const startedAt = Date.now();
  let firstOutputAt: number | null = null;
  while (true) {
    if (liveWireId(threadId, slotId) !== wireId) return 'gone';
    const progress = terminalOwner.outputProgress(threadId, slotId);
    if (progress && progress.bytes > 0 && firstOutputAt === null) firstOutputAt = Date.now();
    const readiness = inputReadiness({
      bytes: progress?.bytes ?? 0,
      firstOutputAt,
      lastOutputAt: progress?.at ?? 0,
      startedAt,
      now: Date.now(),
    });
    if (readiness !== 'wait') return readiness;
    await delay(PROMPT_POLL_MS);
  }
}

/**
 * Wait for the program to answer the keystrokes it was just sent.
 *
 * New output is that answer: these programs echo what is typed into their input
 * box. Nothing coming back means the write reached a program that was not
 * reading, and pressing Enter on top of that is how a prompt gets turned into
 * the answer to some first-run question.
 */
async function whenEchoed(
  threadId: string,
  slotId: string,
  wireId: string,
  bytesBefore: number,
): Promise<'echoed' | 'silent' | 'gone'> {
  const deadline = Date.now() + PROMPT_ECHO_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (liveWireId(threadId, slotId) !== wireId) return 'gone';
    if ((terminalOwner.outputProgress(threadId, slotId)?.bytes ?? 0) > bytesBefore) return 'echoed';
    await delay(PROMPT_POLL_MS);
  }
  return 'silent';
}

/**
 * Deliver a prompt to a Terminal agent, the way a person would: type it into
 * the input box the agent is showing, then press Enter.
 *
 * The order is the whole contract. Wait for the process, wait for its interface
 * to finish painting, type, then submit - and re-check the wire before the
 * submit so an Enter can never land in a process that replaced the one which
 * received the text.
 *
 * `agentName` is here only to explain a failure in the person's own words. A
 * prompt that cannot be delivered must say so rather than disappear, so this
 * rejects with copy the composer can show directly.
 */
export async function sendTerminalPrompt(
  threadId: string,
  slotId: string,
  agentName: string,
  text: string,
): Promise<void> {
  const keystrokes = terminalPromptKeystrokes(text);
  if (!keystrokes) return;
  await deliverTerminalPrompt(threadId, slotId, agentName, (wireId) => ptyWrite(wireId, keystrokes));
}

/**
 * Deliver an Agent sessions handover, which this layer never sees.
 *
 * Same ordering and the same failures as {@link sendTerminalPrompt}; only the
 * write differs, because the text is redeemed natively from a single-use
 * ticket. Sharing the sequencing is the point: the wait-then-check-then-submit
 * contract is subtle enough that a second copy of it would drift.
 */
export async function sendTerminalContinuation(
  threadId: string,
  slotId: string,
  agentName: string,
  ticketId: string,
): Promise<void> {
  await deliverTerminalPrompt(
    threadId,
    slotId,
    agentName,
    (wireId) => ptyWriteAgentPrompt(wireId, ticketId),
  );
}

/** The shared ordering both delivery paths depend on. */
async function deliverTerminalPrompt(
  threadId: string,
  slotId: string,
  agentName: string,
  write: (wireId: string) => Promise<void>,
): Promise<void> {
  const stopped = new Error(`${agentName} stopped before it received that message.`);
  const wireId = await whenTerminalLive(threadId, slotId);
  if (!wireId) {
    throw new Error(`${agentName} isn't running yet. Start it, then send this again.`);
  }
  const readiness = await whenReadyForInput(threadId, slotId, wireId);
  if (readiness === 'gone') throw stopped;
  if (readiness === 'silent') {
    throw new Error(`${agentName} hasn't finished starting. Send this again in a moment.`);
  }
  const bytesBefore = terminalOwner.outputProgress(threadId, slotId)?.bytes ?? 0;
  await write(wireId);
  const echo = await whenEchoed(threadId, slotId, wireId, bytesBefore);
  if (echo === 'gone') throw stopped;
  if (echo === 'silent') {
    throw new Error(`${agentName} didn't take that message. Try sending it again.`);
  }
  await delay(PROMPT_SUBMIT_DELAY_MS);
  if (liveWireId(threadId, slotId) !== wireId) throw stopped;
  await ptyWrite(wireId, TERMINAL_SUBMIT_KEY);
}

export interface TerminalPaneProps {
  slotId: string;
  threadId: string;
  cwd: string;
  active?: boolean;
  bottomGutter?: string;
  launch?: TerminalLaunch;
  /**
   * Move focus out of the terminal.
   *
   * xterm swallows Tab, so a full-surface terminal with no way out is a
   * keyboard trap. F6 is the escape and this is where it lands.
   */
  onEscapeFocus?: () => void;
}

export function TerminalPane({
  slotId,
  threadId,
  cwd,
  active = true,
  bottomGutter = '0px',
  launch,
  onEscapeFocus,
}: TerminalPaneProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const shellStyle = { '--exec-terminal-bottom-gutter': bottomGutter } as CSSProperties;
  // Read through a ref so changing the handler does not tear down the session.
  const escapeRef = useRef(onEscapeFocus);
  escapeRef.current = onEscapeFocus;

  // The selected xterm must replace the previous tab's imperative DOM before
  // WebKit paints. A passive effect leaves the old terminal visible for at
  // least one frame, and under load it can remain visible noticeably longer.
  useLayoutEffect(() => {
    if (!IS_TAURI || !containerRef.current) return;
    const container = containerRef.current;
    const record = recordFor(threadId, slotId);
    terminalOwner.retain(threadId, slotId, cwd, launch);
    terminalOwner.setDataHandler(threadId, slotId, cwd, (data) => record.term.write(data), launch);
    record.term.options.theme = terminalTheme();
    dock(record, container);

    // Intercept before xterm turns the key into bytes for the program. F6 is
    // not meaningful to any TUI we launch, so claiming it costs nothing and
    // gives keyboard users a reliable exit.
    record.term.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown' && event.key === 'F6' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        escapeRef.current?.();
        return false;
      }
      return true;
    });

    const themeObserver = new MutationObserver(() => { record.term.options.theme = terminalTheme(); });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (active) void terminalOwner.reveal(threadId, slotId, cwd, launch);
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
      void terminalOwner.reveal(threadId, slotId, cwd, launch);
    });
  }, [active, slotId, threadId]);

  if (!IS_TAURI) return <div data-terminal-pane={slotId} className="flex h-full items-start bg-background px-4 py-3 font-mono text-[12.5px] leading-relaxed">Terminal</div>;
  return <div data-terminal-pane={slotId} className="exec-terminal-shell h-full w-full overflow-hidden" style={shellStyle}><div ref={containerRef} className="h-full w-full overflow-hidden" /></div>;
}
