import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** Native code admits this path only when it resolves inside the authenticated thread worktree. */
export const ptyCreate = (
  id: string,
  threadId: string,
  cwd: string,
  cols: number,
  rows: number,
): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('pty_create', { id, thread_id: threadId, cwd, cols, rows });

/**
 * Start a reviewed Terminal agent without accepting a program, arguments,
 * environment, or directory from the renderer.
 */
export const ptyCreateAgent = (
  id: string,
  threadId: string,
  agentId: string,
  cols: number,
  rows: number,
  prompt: string | null = null,
): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('pty_create_agent', {
        id,
        thread_id: threadId,
        agent_id: agentId,
        cols,
        rows,
        prompt,
      });

/** Reopen a native-approved Terminal agent session from its opaque ticket. */
export const ptyCreateAgentSession = (
  id: string,
  ticketId: string,
  cols: number,
  rows: number,
): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('pty_create_agent_session', { id, ticket_id: ticketId, cols, rows });

/** Send raw input (keystrokes, paste, control sequences) to a PTY. */
export const ptyWrite = (id: string, data: string): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('pty_write', { id, data });

/** Redeem a native-minted handover ticket into a Terminal agent. */
export const ptyWriteAgentPrompt = (id: string, ticketId: string): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('pty_write_agent_prompt', { id, ticket_id: ticketId });

/** Notify a PTY of a terminal resize so its shell can reflow. */
export const ptyResize = (id: string, cols: number, rows: number): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('pty_resize', { id, cols, rows });

/** A terminal's stream position and the recent output behind it. See `ptySync`. */
export interface PtySyncResult {
  /** Absolute stream offsets, in bytes, of `replay`. */
  start: number;
  end: number;
  /** Base64 of the recent output. */
  replay: string;
}

/**
 * Marks a point in a running terminal's stream. A `pty-sync` event carrying `nonce` and `end` is
 * delivered, in order, between the data events before that point and those after it, so a window
 * that was already listening can tell which events `replay` already holds.
 */
export const ptySync = (id: string, nonce: string): Promise<PtySyncResult> =>
  isBrowserPreview
    ? Promise.resolve({ start: 0, end: 0, replay: '' })
    : invokeFinite<PtySyncResult>('pty_sync', { id, nonce });

/** Kill one shell and release its PTY resources. */
export const ptyClose = (id: string): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('pty_close', { id });

/** Close every terminal owned by a worktree before its files are removed. */
export const ptyCloseThread = (threadId: string): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('pty_close_thread', { thread_id: threadId });

/** Subscribe to one PTY's base64 output chunks and return its teardown. */
export const onPtyData = (
  id: string,
  handler: (base64Chunk: string) => void,
): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<string>(`pty-data-${id}`, (event) => handler(event.payload));

export interface PtyExitPayload {
  id: string;
  reason: string;
}

/** Subscribe to one PTY's terminal exit event and return its teardown. */
export const onPtyExit = (
  id: string,
  handler: (payload: PtyExitPayload) => void,
): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<PtyExitPayload>(`pty-exit-${id}`, (event) => handler(event.payload));

export interface PtySyncPayload {
  nonce: string;
  offset: number;
}

/** Subscribe to one PTY's sync points and return its teardown. */
export const onPtySync = (
  id: string,
  handler: (payload: PtySyncPayload) => void,
): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<PtySyncPayload>(`pty-sync-${id}`, (event) => handler(event.payload));
