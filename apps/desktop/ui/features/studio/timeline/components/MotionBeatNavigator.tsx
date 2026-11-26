import { useId, useMemo } from 'react';
import { computeVisibleBeatRanges, type Fps, type MotionClip } from 'exec-video/model';

export interface MotionBeatNavigatorProps {
  readonly clip: MotionClip;
  readonly fps: Fps;
  readonly currentFrame?: number | undefined;
  readonly onSeek?: ((frame: number) => void) | undefined;
}

function formatBeatTime(frame: number, fps: Fps): string {
  const totalTenths = Math.max(0, Math.round((frame / fps) * 10));
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

export function MotionBeatNavigator({
  clip,
  fps,
  currentFrame,
  onSeek,
}: MotionBeatNavigatorProps) {
  const headingId = useId();
  const visibleBeats = useMemo(
    () => computeVisibleBeatRanges(clip, fps),
    [clip.start, clip.dur, clip.inMs, clip.beats, fps],
  );

  if (!clip.beats || clip.beats.length === 0) return null;

  return (
    <section
      aria-labelledby={headingId}
      data-testid="motion-beat-navigator"
      className="flex flex-col gap-2 border-t border-border pt-3"
    >
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center justify-between gap-2">
          <h3 id={headingId} className="font-semibold text-foreground">Visual beats</h3>
          <span
            data-testid="motion-beat-count"
            className="rounded-pill border border-border/60 bg-muted/50 px-1.5 py-0.5 type-micro text-muted-foreground tabular-nums"
          >
            {visibleBeats.length}
          </span>
        </div>
        <p className="type-micro text-muted-foreground">
          Named ranges in shared source - trim or split placements on the timeline.
        </p>
      </div>

      {visibleBeats.length === 0 ? (
        <p className="rounded-sm border border-border/60 bg-muted/40 px-2.5 py-2 type-micro text-muted-foreground">
          No beats fall inside this trimmed window.
        </p>
      ) : (
        <ul className="divide-rows overflow-hidden rounded-card border border-border bg-card/60">
          {visibleBeats.map((beat) => {
            const active =
              currentFrame !== undefined &&
              currentFrame >= beat.startF &&
              currentFrame < beat.endF;
            const trimmed = beat.clippedStart || beat.clippedEnd;
            const range = `${formatBeatTime(beat.startF, fps)} - ${formatBeatTime(beat.endF, fps)}`;
            return (
              <li key={beat.id}>
                <button
                  type="button"
                  data-testid={`motion-beat-${beat.id}`}
                  aria-current={active ? 'time' : undefined}
                  onClick={() => onSeek?.(beat.startF)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring ${
                    active ? 'bg-accent text-foreground' : 'text-foreground'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={`truncate type-caption ${active ? 'font-semibold' : 'font-medium'}`}>
                      {beat.label}
                    </span>
                    {trimmed && (
                      <span className="shrink-0 rounded-pill border border-border/60 bg-muted/60 px-1.5 py-0.5 type-micro text-muted-foreground">
                        Trimmed
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 type-micro text-muted-foreground tabular-nums">
                    {range}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
