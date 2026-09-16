import type { LoopRun, LoopView } from './contracts.js';

/** The attention-first state used by Loop indexes and detail views. */
export type LoopDisplayState = 'needs-attention' | 'paused' | 'active';

export function loopDisplayState(loop: LoopView): LoopDisplayState {
  const status = loop.latestRun?.status;
  if (status === 'blocked' || status === 'failed' || status === 'time_limit_exceeded') {
    return 'needs-attention';
  }
  return loop.state === 'paused' ? 'paused' : 'active';
}

/** Whether a Run needs a person to take action. */
export function runNeedsAttention(run: LoopRun | null): boolean {
  return (
    run?.status === 'blocked' ||
    run?.status === 'failed' ||
    run?.status === 'time_limit_exceeded'
  );
}

export function isTerminalLoopRun(run: LoopRun): boolean {
  return (
    run.status === 'failed' ||
    run.status === 'time_limit_exceeded' ||
    run.status === 'stopped'
  );
}

/** Preparing owns in-flight filesystem work and cannot be canceled. */
export function canCancelLoopRun(run: LoopRun): boolean {
  return run.status === 'queued' || run.status === 'ready' || run.status === 'blocked';
}
