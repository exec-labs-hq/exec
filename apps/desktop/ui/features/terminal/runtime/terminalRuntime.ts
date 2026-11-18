import {
  onPtyData,
  onPtyExit,
  ptyClose,
  ptyCloseThread,
  ptyCreate,
  ptyCreateAgent,
  ptyCreateAgentSession,
  ptyResize,
} from '../../../platform/tauri/terminal/pty.js';
import { TerminalSessionOwner } from './session-owner/TerminalSessionOwner.js';
import type { TerminalRuntime } from './session-owner/contracts.js';

export const isTauriTerminalRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const hasTauriTerminalRuntime = (): boolean =>
  isTauriTerminalRuntime || (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window);

export const MIN_RESIZE_COLS = 2;
export const MIN_RESIZE_ROWS = 1;
export const MAX_PENDING_TERMINAL_BYTES = 1_048_576;

export interface TerminalViewEntry {
  term: {
    readonly cols: number;
    readonly rows: number;
    readonly buffer: {
      readonly active: {
        readonly baseY: number;
        getLine(row: number): { translateToString(trimRight?: boolean): string } | undefined;
      };
    };
    write(data: string | Uint8Array, callback?: () => void): void;
    dispose(): void;
  };
  input: { dispose: () => void };
  resize: { dispose: () => void };
  linkProvider: { dispose: () => void };
}

interface PendingTerminalQueue {
  chunks: Uint8Array[];
  bytes: number;
}

interface InFlightChunk {
  id: number;
  data: Uint8Array;
}

interface InFlightTerminalQueue {
  nextId: number;
  items: InFlightChunk[];
  bytes: number;
}

export const views = new Map<string, Map<string, TerminalViewEntry>>();
const pendingOutput = new Map<string, PendingTerminalQueue>();
const inFlightOutput = new Map<string, InFlightTerminalQueue>();
const listenerCleanup = new Map<string, () => void>();
export const linkHandlers = new Map<string, (url: string) => void>();

function writeTrackedTerminalChunk(
  key: string,
  term: Pick<TerminalViewEntry['term'], 'write'>,
  data: Uint8Array,
): void {
  if (data.byteLength === 0) {
    term.write(data);
    return;
  }
  let queue = inFlightOutput.get(key);
  if (!queue) {
    queue = { nextId: 1, items: [], bytes: 0 };
    inFlightOutput.set(key, queue);
  }
  const id = queue.nextId++;
  const stored = data.byteLength >= MAX_PENDING_TERMINAL_BYTES
    ? data.slice(data.byteLength - MAX_PENDING_TERMINAL_BYTES)
    : data;
  if (stored.byteLength >= MAX_PENDING_TERMINAL_BYTES) {
    queue.items = [{ id, data: stored }];
    queue.bytes = stored.byteLength;
  } else {
    queue.items.push({ id, data: stored });
    queue.bytes += stored.byteLength;
    while (queue.bytes > MAX_PENDING_TERMINAL_BYTES && queue.items.length > 0) {
      const oldest = queue.items.shift()!;
      queue.bytes -= oldest.data.byteLength;
    }
  }
  term.write(data, () => {
    const active = inFlightOutput.get(key);
    if (!active) return;
    const index = active.items.findIndex((item) => item.id === id);
    if (index === -1) return;
    const [removed] = active.items.splice(index, 1);
    if (removed) active.bytes = Math.max(0, active.bytes - removed.data.byteLength);
    if (active.items.length === 0) inFlightOutput.delete(key);
  });
}

function bufferedScreenText(chunks: readonly Uint8Array[]): string {
  const decoder = new TextDecoder();
  let raw = '';
  for (const chunk of chunks) raw += decoder.decode(chunk, { stream: true });
  raw += decoder.decode();
  const clearParts = raw.split(/\x1b(?:\[[23]J|c)/);
  const visible = clearParts[clearParts.length - 1] ?? '';
  const stripped = visible
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[P^_][\s\S]*?\x1b\\/g, '')
    .replace(/\x1b\[(\d*)C/g, (_m, n: string) => ' '.repeat(Math.min(Math.max(Number(n || '1'), 1), 16)))
    .replace(/\x1b\[\d*[EB]/g, '\n')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  const lines: string[] = [];
  for (const row of stripped.split('\n')) {
    const segments = row.split('\r');
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const candidate = segments[i]!.trimEnd();
      if (candidate) { lines.push(candidate); break; }
    }
  }
  return lines.slice(-24).join('\n');
}

export function writeOrBufferTerminalOutput(threadId: string, slotId: string, data: Uint8Array): void {
  const key = `${threadId}:${slotId}`;
  const existing = views.get(threadId)?.get(slotId);
  if (existing) {
    writeTrackedTerminalChunk(key, existing.term, data);
    return;
  }
  if (data.byteLength === 0) return;
  let queue = pendingOutput.get(key);
  if (!queue) {
    queue = { chunks: [], bytes: 0 };
    pendingOutput.set(key, queue);
  }
  if (data.byteLength >= MAX_PENDING_TERMINAL_BYTES) {
    const tail = data.slice(data.byteLength - MAX_PENDING_TERMINAL_BYTES);
    queue.chunks = [tail];
    queue.bytes = tail.byteLength;
    return;
  }
  queue.chunks.push(data);
  queue.bytes += data.byteLength;
  while (queue.bytes > MAX_PENDING_TERMINAL_BYTES && queue.chunks.length > 0) {
    const oldest = queue.chunks.shift()!;
    queue.bytes -= oldest.byteLength;
  }
}

export function drainPendingTerminalOutput(threadId: string, slotId: string): Uint8Array[] {
  const key = `${threadId}:${slotId}`;
  const queue = pendingOutput.get(key);
  if (!queue) return [];
  pendingOutput.delete(key);
  return queue.chunks;
}

export function flushPendingTerminalOutput(
  threadId: string,
  slotId: string,
  term: Pick<TerminalViewEntry['term'], 'write'>,
): void {
  const key = `${threadId}:${slotId}`;
  for (const chunk of drainPendingTerminalOutput(threadId, slotId)) {
    writeTrackedTerminalChunk(key, term, chunk);
  }
}

export function setTerminalLinkHandler(threadId: string, slotId: string, handler: (url: string) => void): void {
  linkHandlers.set(`${threadId}:${slotId}`, handler);
}

export function clearTerminalLinkHandler(threadId: string, slotId: string): void {
  linkHandlers.delete(`${threadId}:${slotId}`);
}

/** Text of the visible viewport only, including pre-xterm and un-flushed write buffers. */
export function terminalScreenText(threadId: string, slotId: string): string {
  const key = `${threadId}:${slotId}`;
  const term = views.get(threadId)?.get(slotId)?.term;
  const pending = pendingOutput.get(key)?.chunks ?? [];
  const inFlight = inFlightOutput.get(key)?.items.map((item) => item.data) ?? [];
  if (!term) {
    return pending.length > 0 ? bufferedScreenText(pending) : '';
  }
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let row = buffer.baseY; row < buffer.baseY + term.rows; row += 1) {
    const text = buffer.getLine(row)?.translateToString(true);
    if (text) lines.push(text);
  }
  if (pending.length === 0 && inFlight.length === 0) {
    return lines.join('\n');
  }
  const unparsed = bufferedScreenText([...inFlight, ...pending]);
  if (!unparsed) return lines.join('\n');
  return lines.length > 0 ? `${lines.join('\n')}\n${unparsed}` : unparsed;
}

export function disposeTerminalView(threadId: string, slotId: string): void {
  const key = `${threadId}:${slotId}`;
  pendingOutput.delete(key);
  inFlightOutput.delete(key);
  linkHandlers.delete(key);
  const slots = views.get(threadId);
  const record = slots?.get(slotId);
  if (!slots || !record) return;
  record.input.dispose();
  record.resize.dispose();
  record.linkProvider.dispose();
  record.term.dispose();
  slots.delete(slotId);
  if (slots.size === 0) views.delete(threadId);
}

function decodeBase64(chunk: string): Uint8Array {
  return Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0));
}

const runtime: TerminalRuntime = {
  async start({ threadId, slotId, cwd, launch, wireId, onData, onExit }): Promise<void> {
    const existing = views.get(threadId)?.get(slotId);
    const cols = Math.max(MIN_RESIZE_COLS, existing?.term.cols ?? 80);
    const rows = Math.max(MIN_RESIZE_ROWS, existing?.term.rows ?? 24);
    const unlistenData = await onPtyData(wireId, (chunk) => onData(decodeBase64(chunk)));
    const unlistenExit = await onPtyExit(wireId, () => {
      listenerCleanup.get(wireId)?.();
      listenerCleanup.delete(wireId);
      onExit();
    });
    listenerCleanup.set(wireId, () => { unlistenData(); unlistenExit(); });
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
