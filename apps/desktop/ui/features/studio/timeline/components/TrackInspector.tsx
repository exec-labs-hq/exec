import { useEffect, useRef } from 'react';
import { Lock, Unlock, Volume2, VolumeX } from 'lucide-react';
import type { Track, TrackKind } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';

export interface TrackInspectorProps {
  readonly track: Track;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

const SUPPORTS_GAIN = new Set<TrackKind>(['video', 'music', 'voice', 'sfx']);
const SUPPORTS_DUCK = new Set<TrackKind>(['music', 'voice', 'sfx']);

export function TrackInspector({ track, onDispatchOps }: TrackInspectorProps) {
  const nameRef = useRef<HTMLInputElement | null>(null);
  const gainRef = useRef<HTMLInputElement | null>(null);
  const duckDbRef = useRef<HTMLInputElement | null>(null);
  const latestRef = useRef({ track, onDispatchOps });
  latestRef.current = { track, onDispatchOps };

  useEffect(() => {
    if (nameRef.current) nameRef.current.value = track.name;
    if (gainRef.current) gainRef.current.value = String(track.gainDb);
    if (duckDbRef.current) duckDbRef.current.value = String(track.duckDb ?? -12);
  }, [track.id, track.name, track.gainDb, track.duckDb]);

  useEffect(() => {
    const nameEl = nameRef.current;
    const gainEl = gainRef.current;
    const duckEl = duckDbRef.current;
    const onName = () => {
      const next = nameEl?.value.trim();
      if (next && next !== latestRef.current.track.name) {
        latestRef.current.onDispatchOps([{ op: 'track_set', id: latestRef.current.track.id, name: next }]);
      }
    };
    const onGain = () => {
      const val = Number(gainEl?.value);
      if (Number.isFinite(val)) {
        const clamped = Math.max(-60, Math.min(12, Math.round(val * 10) / 10));
        latestRef.current.onDispatchOps([{ op: 'track_set', id: latestRef.current.track.id, gainDb: clamped }]);
      }
    };
    const onDuckDb = () => {
      const val = Number(duckEl?.value);
      if (Number.isFinite(val)) {
        const clamped = Math.max(-40, Math.min(0, Math.round(val)));
        latestRef.current.onDispatchOps([{ op: 'track_set', id: latestRef.current.track.id, duck: true, duckDb: clamped }]);
      }
    };
    nameEl?.addEventListener('change', onName);
    gainEl?.addEventListener('change', onGain);
    duckEl?.addEventListener('change', onDuckDb);
    return () => {
      nameEl?.removeEventListener('change', onName);
      gainEl?.removeEventListener('change', onGain);
      duckEl?.removeEventListener('change', onDuckDb);
    };
  }, [track.id]);

  return (
    <div data-testid="timeline-track-inspector" className="flex flex-col gap-2.5 p-2.5 type-micro text-foreground">
      <label className="flex flex-col gap-1">
        <span className="text-muted-foreground">Track name</span>
        <input
          ref={nameRef}
          type="text"
          aria-label="Track name"
          defaultValue={track.name}
          className="h-6 rounded-sm border border-border bg-control px-2 text-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary"
        />
      </label>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="Mute track"
          aria-pressed={track.muted}
          onClick={() => onDispatchOps([{ op: 'track_set', id: track.id, muted: !track.muted }])}
          className={`flex flex-1 items-center justify-center gap-1 rounded-sm border border-border py-1 transition-colors duration-(--duration-fast) ${
            track.muted ? 'bg-accent text-act' : 'bg-control text-muted-foreground hover:text-foreground'
          }`}
        >
          {track.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
          <span>{track.muted ? 'Muted' : 'Mute'}</span>
        </button>
        <button
          type="button"
          aria-label="Lock track"
          aria-pressed={track.locked}
          onClick={() => onDispatchOps([{ op: 'track_set', id: track.id, locked: !track.locked }])}
          className={`flex flex-1 items-center justify-center gap-1 rounded-sm border border-border py-1 transition-colors duration-(--duration-fast) ${
            track.locked ? 'bg-accent text-primary' : 'bg-control text-muted-foreground hover:text-foreground'
          }`}
        >
          {track.locked ? <Lock size={11} /> : <Unlock size={11} />}
          <span>{track.locked ? 'Locked' : 'Lock'}</span>
        </button>
      </div>

      {SUPPORTS_GAIN.has(track.kind) && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Gain (dB)</span>
          <input
            ref={gainRef}
            type="number"
            aria-label="Track gain dB"
            min={-60}
            max={12}
            step={1}
            defaultValue={track.gainDb}
            className="h-6 w-16 rounded-sm border border-border bg-control px-1.5 text-right tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary"
          />
        </div>
      )}

      {SUPPORTS_DUCK.has(track.kind) && (
        <div className="flex flex-col gap-1.5 border-t border-border pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Duck music under voice</span>
            <button
              type="button"
              aria-label="Duck music under voice"
              aria-pressed={Boolean(track.duck)}
              onClick={() =>
                onDispatchOps([{
                  op: 'track_set',
                  id: track.id,
                  duck: !track.duck,
                  duckDb: track.duckDb ?? -12,
                }])
              }
              className={`rounded-sm border border-border px-2 py-0.5 transition-colors duration-(--duration-fast) ${
                track.duck ? 'bg-primary text-primary-foreground font-medium' : 'bg-control text-muted-foreground hover:text-foreground'
              }`}
            >
              {track.duck ? 'On' : 'Off'}
            </button>
          </div>
          {track.duck && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Duck amount (dB)</span>
              <input
                ref={duckDbRef}
                type="number"
                aria-label="Duck amount dB"
                min={-40}
                max={0}
                defaultValue={track.duckDb ?? -12}
                className="h-6 w-16 rounded-sm border border-border bg-control px-1.5 text-right tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
