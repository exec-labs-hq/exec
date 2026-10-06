import type { LoopView } from './contracts.js';

/** A paused schedule wins; a live pursuit supersedes its prior achievement. */
export function loopState(loop: LoopView) {
  if (loop.state === 'paused' && loop.pause?.source === 'user') return {variant: 'neutral' as const, label: 'Paused', title: loop.pause?.source === 'user' ? 'Paused by you.' : 'Exec paused this Loop. Open its latest Run for details.'};
  if (loop.latestRunPhase === 'needs_human' || loop.latestRunNeedsHuman) return {variant: 'warning' as const, label: 'Needs you', title: 'Open the latest Run to see what happened.'};
  if (['queued','preparing','running'].includes(loop.latestRunPhase ?? '')) return {variant: 'accent' as const, label: 'Working', title: undefined};
  if (loop.state === 'paused') return {variant: 'neutral' as const, label: 'Paused', title: 'Exec paused this Loop. Open its latest Run for details.'};
  if (loop.latestRunVerdict === 'achieved' || loop.completedAtMs) return {variant: 'success' as const, label: 'Achieved', title: undefined};
  return {variant: 'neutral' as const, label: 'Waiting', title: undefined};
}
