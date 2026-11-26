import { useEffect, useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Track, TrackKind } from 'exec-video/model';
import {
  LockGlyph,
  UnlockGlyph,
  VolumeGlyph,
  VolumeMutedGlyph,
} from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';

export interface TrackInspectorProps {
  readonly track: Track;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

const SUPPORTS_GAIN: Partial<Record<TrackKind, true>> = { video: true, music: true, voice: true, sfx: true };
const SUPPORTS_DUCK: Partial<Record<TrackKind, true>> = { music: true, voice: true, sfx: true };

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

  const duckChecked = Boolean(track.duck);

  return (
    <div data-testid="timeline-track-inspector" className="flex flex-col gap-2.5 p-3 type-caption text-foreground">
      <label className="flex flex-col gap-1">
        <span className="text-muted-foreground">Track name</span>
        <input
          ref={nameRef}
          type="text"
          aria-label="Track name"
          defaultValue={track.name}
          className={`${INSPECTOR_FIELD} h-7`}
        />
      </label>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="Mute track"
          aria-pressed={track.muted}
          onClick={() => onDispatchOps([{ op: 'track_set', id: track.id, muted: !track.muted }])}
          className={`flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-compact-control border px-2 type-button transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            track.muted ? 'border-border-strong bg-accent font-medium text-foreground' : 'border-border bg-control text-muted-foreground hover:text-foreground'
          }`}
        >
          <span aria-hidden="true" className="inline-flex">
            <Icon icon={track.muted ? VolumeMutedGlyph : VolumeGlyph} size="xsm" color="inherit" />
          </span>
          <span>{track.muted ? 'Muted' : 'Mute'}</span>
        </button>
        <button
          type="button"
          aria-label="Lock track"
          aria-pressed={track.locked}
          onClick={() => onDispatchOps([{ op: 'track_set', id: track.id, locked: !track.locked }])}
          className={`flex h-7 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-compact-control border px-2 type-button transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            track.locked ? 'border-primary/40 bg-primary/10 font-medium text-primary' : 'border-border bg-control text-muted-foreground hover:text-foreground'
          }`}
        >
          <span aria-hidden="true" className="inline-flex">
            <Icon icon={track.locked ? LockGlyph : UnlockGlyph} size="xsm" color="inherit" />
          </span>
          <span>{track.locked ? 'Locked' : 'Lock'}</span>
        </button>
      </div>

      {SUPPORTS_GAIN[track.kind] && (
        <label className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Gain (dB)</span>
          <input
            ref={gainRef}
            type="number"
            aria-label="Track gain dB"
            min={-60}
            max={12}
            step={1}
            defaultValue={track.gainDb}
            className={`${INSPECTOR_FIELD} h-7 w-16 text-right tabular-nums`}
          />
        </label>
      )}

      {SUPPORTS_DUCK[track.kind] && (
        <div className="flex flex-col gap-2 border-t border-border pt-2.5">
          <h3 className="font-semibold">Mixing</h3>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Duck music under voice</span>
            <button
              type="button"
              role="switch"
              aria-label="Duck music under voice"
              aria-checked={duckChecked}
              onClick={() =>
                onDispatchOps([{
                  op: 'track_set',
                  id: track.id,
                  duck: !track.duck,
                  duckDb: track.duckDb ?? -12,
                }])
              }
              className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-compact-control px-1.5 text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                aria-hidden="true"
                className={`inline-flex h-4 w-7 shrink-0 items-center rounded-pill border p-0.5 transition-colors duration-(--duration-fast) ${
                  duckChecked ? 'justify-end border-primary bg-primary' : 'justify-start border-border-strong bg-muted'
                }`}
              >
                <span className={`size-2.5 rounded-pill ${duckChecked ? 'bg-primary-foreground' : 'bg-muted-foreground'}`} />
              </span>
              <span className={duckChecked ? 'font-medium text-foreground' : undefined}>{duckChecked ? 'On' : 'Off'}</span>
            </button>
          </div>
          {track.duck && (
            <label className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Duck amount (dB)</span>
              <input
                ref={duckDbRef}
                type="number"
                aria-label="Duck amount dB"
                min={-40}
                max={0}
                defaultValue={track.duckDb ?? -12}
                className={`${INSPECTOR_FIELD} h-7 w-16 text-right tabular-nums`}
              />
            </label>
          )}
        </div>
      )}
    </div>
  );
}
