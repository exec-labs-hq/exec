import {
  onPtyData,
  onPtyExit,
  ptyClose,
  ptyCreate,
  ptyCreateAgent,
  ptyCreateAgentSession,
  ptyResize,
} from '../../../platform/tauri/terminal/pty.js';
import type { TerminalRuntime } from './session-owner/contracts.js';
import { decodeBase64, joinTerminal, unseenReplay } from './terminalAttach.js';
import { countStreamBytes, startStreamCount, stopStreamCount } from './terminalStreamOffsets.js';

export type TerminalSize = { cols: number; rows: number };

export function createTerminalPtyRuntime(sizeOf: (threadId: string, slotId: string) => TerminalSize): TerminalRuntime {
  const listenerCleanup = new Map<string, () => void>();
  return {
    async start({ threadId, slotId, cwd, launch, wireId, attach, onData, onExit }): Promise<void> {
      const size = (): TerminalSize => sizeOf(threadId, slotId);
      const deliver = (data: Uint8Array): void => {
        countStreamBytes(wireId, data.length);
        onData(data);
      };
      // A terminal created here begins its stream with this view; a worker's or a joined one does not.
      if (!attach && launch.kind !== 'worker') startStreamCount(wireId, 0);
      const cleanups: Array<() => void> = [() => stopStreamCount(wireId)];
      const release = (): void => { cleanups.splice(0).forEach((cleanup) => cleanup()); };
      listenerCleanup.set(wireId, release);
      const watchExit = async (): Promise<void> => {
        cleanups.push(await onPtyExit(wireId, () => {
          listenerCleanup.get(wireId)?.();
          listenerCleanup.delete(wireId);
          onExit();
        }));
      };
      try {
        if (attach) {
          await watchExit();
          cleanups.push(await joinTerminal(wireId, {
            onReplay: (replay) => {
              onData(unseenReplay(replay, attach.offset));
              startStreamCount(wireId, replay.end);
            },
            onData: deliver,
          }));
          await ptyResize(wireId, size().cols, size().rows);
        } else {
          // Listen before acting, so a process's first output and its exit cannot be missed.
          cleanups.push(await onPtyData(wireId, (chunk) => deliver(decodeBase64(chunk))));
          await watchExit();
          const { cols, rows } = size();
          if (launch.kind === 'worker') await ptyResize(wireId, cols, rows);
          else if (launch.kind === 'agent') await ptyCreateAgent(wireId, threadId, launch.agentId, cols, rows, launch.prompt ?? null);
          else if (launch.kind === 'agent-session') await ptyCreateAgentSession(wireId, launch.ticketId, cols, rows);
          else await ptyCreate(wireId, threadId, cwd, cols, rows);
        }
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
}
