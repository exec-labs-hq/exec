import type { SemanticTokenTone } from '../../../components/SemanticToken.js';
import type { LoopView } from './contracts.js';
import type { LoopRun } from './loop-run.js';
import type { LoopRunSnapshot } from './run-page.js';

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
  if (run.verdict === 'achieved') return { tone: 'success', label: 'Achieved', fallbackLine: 'Goal achieved' };
  if (run.phase === 'needs_human' || run.verdict === 'blocked') {
    return { tone: 'warning', label: 'Needs you', fallbackLine: 'Paused and waiting for your input' };
  }
  if (['queued', 'preparing', 'running'].includes(run.phase)) {
    return {
      tone: 'active',
      label: 'Working',
      fallbackLine: run.phase === 'running' ? 'Working in its workspace' : 'Preparing workspace',
    };
  }
  if (run.verdict === 'continue') return { tone: 'active', label: 'Continued', fallbackLine: 'Completed step for next Run' };
  if (run.outcome === 'time_limit_exceeded') {
    return { tone: 'warning', label: 'Time limit reached', fallbackLine: 'Used its full time limit' };
  }
  if (run.outcome === 'failed') return { tone: 'warning', label: 'Needs you', fallbackLine: 'Paused after an issue' };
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

/** Strips internal harness instructions from a stored brief so UI surfaces show only the human goal. */
export function cleanRunBrief(briefSnapshot: string): { goal: string; note: string | null } {
  // The harness appends its sections after the goal, so the last marker is the harness's own.
  const cutAtLast = (text: string, marker: string): [string, string | null] => {
    const index = text.lastIndexOf(marker);
    return index < 0 ? [text, null] : [text.slice(0, index), text.slice(index + marker.length)];
  };
  let [body] = cutAtLast(briefSnapshot, '\n\nUse the exec-loops-guide skill.');
  body = body.trim();
  let note: string | null = null;
  const [beforeNote, said] = cutAtLast(body, '\n\nThe person says: ');
  if (said !== null) {
    note = said.trim() || null;
    body = beforeNote.trim();
  }
  body = cutAtLast(body, '\n\nWhat the previous Run said:\n')[0].trim();
  if (body.startsWith('Your goal:\n')) {
    body = body.slice('Your goal:\n'.length).trim();
  }
  return { goal: body || briefSnapshot.trim(), note };
}
