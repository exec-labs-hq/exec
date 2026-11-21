/** Runtime-only terminal launch identity. Native code remains the launch authority. */
export type TerminalLaunch =
  | { kind: 'shell' }
  | { kind: 'agent'; agentId: string; agentName: string; icon: string; prompt?: string }
  | { kind: 'agent-session'; ticketId: string; agentName: string; icon: string }
  | { kind: 'worker'; workerId?: string; roleId: string; roleName: string; ptyId: string | null; title?: string };

export type SessionState = 'idle' | 'starting' | 'live' | 'closing' | 'closed';

export const SHELL_LAUNCH: TerminalLaunch = { kind: 'shell' };

export function sameTerminalLaunch(left: TerminalLaunch, right: TerminalLaunch): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'agent' && right.kind === 'agent') return left.agentId === right.agentId;
  if (left.kind === 'agent-session' && right.kind === 'agent-session') return left.ticketId === right.ticketId;
  if (left.kind === 'worker' && right.kind === 'worker') return left.workerId === right.workerId && left.ptyId === right.ptyId;
  return true;
}

export interface TerminalSlot {
  id: string;
  title: number;
  cwd: string;
}

export function appendTerminalSlot(slots: readonly TerminalSlot[], id: string, cwd: string): TerminalSlot[] {
  return [...slots, { id, title: (slots.at(-1)?.title ?? 0) + 1, cwd }];
}

/** A running process another window is handing over, and how much of its output the giver's screen holds. */
export interface TerminalAdoption {
  readonly wireId: string;
  readonly offset: number | null;
}

export interface TerminalStartCall {
  threadId: string;
  slotId: string;
  cwd: string;
  launch: TerminalLaunch;
  wireId: string;
  generation: number;
  /**
   * The process already runs, on this id; start joins it instead of creating one. `offset` is how
   * far into its output the screen this view starts from already reaches, or null when it starts blank.
   */
  attach: { offset: number | null } | null;
  onData: (data: Uint8Array) => void;
  onExit: () => void;
}

export interface TerminalRuntime {
  start(call: TerminalStartCall): Promise<void>;
  /**
   * Ends the view's hold on a terminal. `terminate` also ends its process; `detach` leaves the
   * process running for whoever owns it, such as the run that supervises a worker.
   */
  close(wireId: string, how?: 'terminate' | 'detach'): Promise<void>;
}

export interface TerminalSessionSnapshot {
  threadId: string;
  slotId: string;
  cwd: string;
  launch: TerminalLaunch;
  wireId: string | null;
  generation: number;
  refs: number;
  startRequested: boolean;
  state: SessionState;
  lastFailure: string | null;
  outputBytes: number;
  lastOutputAt: number;
}
