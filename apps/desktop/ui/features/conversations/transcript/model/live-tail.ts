export const LIVE_TAIL_THRESHOLD_PX = 80;

/**
 * Resolve whether a transcript scroll event keeps following the live tail.
 * Programmatic follow events are never interpreted as a reader choosing to
 * inspect older history.
 */
export function nextTranscriptLiveTailState(
  wasFollowingLiveTail: boolean,
  programmaticFollowInProgress: boolean,
  metrics: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
): boolean {
  if (programmaticFollowInProgress) return wasFollowingLiveTail;
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < LIVE_TAIL_THRESHOLD_PX;
}
