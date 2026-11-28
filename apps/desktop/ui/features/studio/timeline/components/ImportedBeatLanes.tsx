import { useMemo, type KeyboardEvent } from 'react';
import { clampToFrame, computeVisibleBeatRanges, type Fps, type MotionClip } from 'exec-video/model';
import { sourceFrameForPlacement } from '../model/imported-composition.js';
import { formatTimecode } from '../model/time-format.js';

interface Props {
  readonly clip: MotionClip;
  readonly peers: readonly MotionClip[];
  readonly fps: Fps;
  readonly durationF: number;
  readonly frame: number;
  readonly onSeek: (frame: number) => void;
}

const ROW = 'relative h-6 border-b border-border/60';
const LABEL = 'flex min-w-0 items-center truncate px-3 type-micro text-muted-foreground';
const RANGE = 'absolute inset-y-1 min-w-1 rounded-sm border outline-none focus-visible:ring-1 focus-visible:ring-ring';

export function ImportedBeatLanes({ clip, peers, fps, durationF, frame, onSeek }: Props) {
  const beats = useMemo(() => computeVisibleBeatRanges({ start: 0, dur: durationF, beats: clip.beats }, fps),
    [clip.beats, durationF, fps]);
  const playheadF = Math.min(durationF - 1, frame);
  const percent = (value: number) => `${(100 * value) / durationF}%`;
  const rangeStyle = (startF: number, endF: number) => ({ left: percent(startF), width: percent(endF - startF) });
  const rangeTitle = (label: string, startF: number, endF: number) =>
    `${label} - ${formatTimecode(startF, fps)} to ${formatTimecode(endF, fps)}`;

  const handleRulerKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const frames: Readonly<Record<string, number>> = {
      Home: 0, End: durationF - 1,
      ArrowLeft: playheadF - 1, ArrowDown: playheadF - 1, ArrowRight: playheadF + 1, ArrowUp: playheadF + 1,
    };
    if (!Object.hasOwn(frames, event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    onSeek(clampToFrame(frames[event.key]!, 0, durationF - 1));
  };

  return (
    <div className="quiet-scrollbar min-h-0 flex-1 overflow-y-auto">
      <div className="relative grid grid-cols-[9rem_minmax(0,1fr)]">
        <div className={`${ROW} ${LABEL}`}>Source</div>
        <div className={`${ROW} cursor-ew-resize outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring`}
          role="slider" tabIndex={0} aria-label="Source position" aria-valuemin={0} aria-valuemax={durationF - 1}
          aria-valuenow={playheadF} aria-valuetext={formatTimecode(playheadF, fps)} onKeyDown={handleRulerKeys}
          onPointerDown={(event) => {
            const { left, width } = event.currentTarget.getBoundingClientRect();
            if (width > 0) onSeek(clampToFrame(((event.clientX - left) / width) * durationF, 0, durationF - 1));
          }}>
          <span aria-hidden className="absolute inset-y-0 left-1 flex items-center type-micro tabular-nums text-muted-foreground">{formatTimecode(0, fps)}</span>
          <span aria-hidden className="absolute inset-y-0 right-1 flex items-center type-micro tabular-nums text-muted-foreground">{formatTimecode(durationF, fps)}</span>
        </div>
        <h3 className="col-span-2 border-b border-border px-3 py-1 type-micro font-medium text-muted-foreground">Placements</h3>
        {peers.map((peer) => {
          const startF = Math.min(durationF - 1, sourceFrameForPlacement(peer, fps));
          const endF = Math.min(durationF, startF + peer.dur);
          const name = peer.name || 'Placement';
          const selected = peer.id === clip.id;
          return (
            <div key={peer.id} className="contents">
              <div className={`${ROW} ${LABEL}`} title={name}>{name}</div>
              <div className={ROW}>
                <button type="button" data-source-placement={peer.id} aria-label={`Seek to ${name}`} aria-current={selected || undefined}
                  title={rangeTitle(name, startF, endF)} onClick={() => onSeek(startF)} style={rangeStyle(startF, endF)}
                  className={`${RANGE} ${selected ? 'border-primary/60 bg-primary/20' : 'border-border-strong bg-muted'}`} />
              </div>
            </div>
          );
        })}
        <h3 className="col-span-2 border-b border-border px-3 py-1 type-micro font-medium text-muted-foreground">Visual beats</h3>
        {beats.length === 0 && <p className="col-span-2 px-3 py-2 type-micro text-muted-foreground">This source has no timed beats.</p>}
        {beats.map((beat) => {
          const active = playheadF >= beat.startF && playheadF < beat.endF;
          return (
            <div key={beat.id} className="contents">
              <div className={`${ROW} ${LABEL}`} title={beat.label}>{beat.label}</div>
              <div className={ROW}>
                <button type="button" aria-label={beat.label} aria-current={active ? 'time' : undefined}
                  title={rangeTitle(beat.label, beat.startF, beat.endF)} onClick={() => onSeek(beat.startF)} style={rangeStyle(beat.startF, beat.endF)}
                  className={`${RANGE} ${active ? 'border-primary bg-primary/40' : 'border-border-strong bg-accent'}`} />
              </div>
            </div>
          );
        })}
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 left-36">
          <span className="absolute inset-y-0 w-px bg-primary" style={{ left: percent(playheadF) }} />
        </div>
      </div>
    </div>
  );
}
