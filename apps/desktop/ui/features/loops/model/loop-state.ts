import type { SemanticTokenTone } from '../../../components/SemanticToken.js';
import type { LoopView } from './contracts.js';
import type { LoopRun } from './loop-run.js';
import type { LoopRunSnapshot } from './run-page.js';
import { runNeedsYou } from './run-history.js';

export interface LoopStateBadge {
  tone: SemanticTokenTone;
  label: string;
  title?: string;
}

/** A paused schedule wins; a live pursuit supersedes its prior achievement. */
export function loopState(loop: LoopView): LoopStateBadge {
  if (loop.state === 'paused' && loop.pause?.source === 'user') {
    return { tone: 'neutral', label: 'Paused', title: 'Paused by you.' };
  }
  if (loop.latestRunPhase === 'needs_human' || loop.latestRunNeedsHuman) {
    return { tone: 'warning', label: 'Needs you', title: 'Open the latest Run to see what happened.' };
  }
  if (['queued', 'preparing', 'running'].includes(loop.latestRunPhase ?? '')) {
    return { tone: 'active', label: 'Working' };
  }
  if (loop.state === 'paused') {
    return { tone: 'neutral', label: 'Paused', title: 'Exec paused this Loop. Open its latest Run for details.' };
  }
  if (loop.latestRunVerdict === 'achieved' || loop.completedAtMs) {
    return { tone: 'success', label: 'Achieved' };
  }
  return { tone: 'neutral', label: 'Waiting' };
}

export function loopRunState(run: LoopRun): { tone: SemanticTokenTone; label: string; fallbackLine: string } {
  if (runNeedsYou(run)) {
    const fallbackLine = run.phase === 'needs_human' || run.verdict === 'blocked'
      ? 'Paused and waiting for your input'
      : run.outcome === 'time_limit_exceeded' ? 'Used its full time limit' : 'Paused after an issue';
    return { tone: 'warning', label: 'Needs you', fallbackLine };
  }
  if (run.verdict === 'achieved') return { tone: 'success', label: 'Achieved', fallbackLine: 'Goal achieved' };
  if (['queued', 'preparing', 'running'].includes(run.phase)) {
    return {
      tone: 'active',
      label: 'Working',
      fallbackLine: run.phase === 'running' ? 'Working in its workspace' : 'Preparing workspace',
    };
  }
  if (run.outcome === 'time_limit_exceeded') {
    return { tone: 'neutral', label: 'Time limit reached', fallbackLine: 'Used its full time limit' };
  }
  if (run.outcome === 'failed') return { tone: 'neutral', label: 'Failed', fallbackLine: 'Run ended with an issue' };
  if (run.verdict === 'blocked' || run.phase === 'needs_human') {
    return { tone: 'neutral', label: 'Paused', fallbackLine: 'Run paused' };
  }
  if (run.verdict === 'continue') return { tone: 'active', label: 'Continued', fallbackLine: 'Completed step for next Run' };
  if (run.outcome === 'stopped') return { tone: 'neutral', label: 'Stopped', fallbackLine: 'Stopped before completion' };
  if (run.outcome === 'succeeded') return { tone: 'success', label: 'Completed', fallbackLine: 'Run completed' };
  return { tone: 'neutral', label: 'Finished', fallbackLine: 'Run finished' };
}

export function loopRunSnapshotState(snapshot: LoopRunSnapshot): LoopStateBadge {
  if (snapshot.pause) {
    return snapshot.pause.awaitingInput
      ? { tone: 'warning', label: 'Needs you' }
      : snapshot.run.outcome === 'time_limit_exceeded'
        ? { tone: 'warning', label: 'Time limit reached' }
        : { tone: 'warning', label: 'Needs you' };
  }
  if (['queued', 'preparing', 'running'].includes(snapshot.run.phase)) return { tone: 'active', label: 'Working' };
  if (snapshot.run.outcome === 'succeeded') return { tone: 'success', label: 'Completed' };
  if (snapshot.run.outcome === 'failed') return { tone: 'danger', label: 'Failed' };
  if (snapshot.run.outcome === 'time_limit_exceeded') return { tone: 'warning', label: 'Time limit reached' };
  if (snapshot.run.outcome === 'stopped') return { tone: 'neutral', label: 'Stopped' };
  return { tone: 'neutral', label: 'Finished' };
}
