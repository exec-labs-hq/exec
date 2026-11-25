import { useEffect } from 'react';

export const IDLE_DECODER_RELEASE_MS = 10_000;

export interface UseIdleReleaseOptions {
  readonly playing: boolean;
  readonly hasLiveDecoder: boolean;
  readonly onRelease: () => void;
  readonly timeoutMs?: number;
}

/**
 * Releases video/audio decoders after 10 s paused (`02-timeline-core.md` s6).
 * Once `hasLiveDecoder` becomes false, schedules zero timers while idle (R14, Law 3).
 */
export function useIdleRelease({
  playing,
  hasLiveDecoder,
  onRelease,
  timeoutMs = IDLE_DECODER_RELEASE_MS,
}: UseIdleReleaseOptions): void {
  useEffect(() => {
    if (playing || !hasLiveDecoder) return;
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timer = null;
      onRelease();
    }, timeoutMs);
    return () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }, [playing, hasLiveDecoder, onRelease, timeoutMs]);
}
