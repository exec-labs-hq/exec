import { useEffect, useId, useRef } from 'react';
import type { Clip, Fps, MediaClip, Timeline, TransitionKind } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { TRANSITION_OPTIONS, buildClearTransitionOps } from '../model/inspector-options.js';
import { buildTransitionOps } from '../model/ops-builders.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';

export interface TransitionMenuProps {
  readonly clip: MediaClip;
  readonly prevClip: Clip | null;
  readonly timeline: Timeline;
  readonly fps: Fps;
  readonly ripple: boolean;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

export function TransitionMenu({
  clip,
  prevClip,
  timeline,
  fps,
  ripple,
  onDispatchOps,
}: TransitionMenuProps) {
  const kindId = useId();
  const framesId = useId();
  const defaultFrames = Math.max(1, Math.round((12 * fps) / 30));
  const maxFrames = prevClip
    ? Math.max(1, Math.floor(Math.min(prevClip.dur, clip.dur) / 2))
    : Math.max(1, Math.floor(clip.dur / 2));
  const currentKind = clip.transition?.kind ?? 'none';
  const currentFrames = clip.transition?.frames ?? Math.min(maxFrames, defaultFrames);
  const framesInputRef = useRef<HTMLInputElement | null>(null);
  const latestRef = useRef({ clip, timeline, ripple, maxFrames, defaultFrames, onDispatchOps });
  latestRef.current = { clip, timeline, ripple, maxFrames, defaultFrames, onDispatchOps };

  useEffect(() => {
    const el = framesInputRef.current;
    if (!el) return;
    el.value = String(currentFrames);
  }, [clip.id, currentFrames]);

  useEffect(() => {
    const el = framesInputRef.current;
    if (!el) return;
    const onNativeChange = () => {
      const cur = latestRef.current;
      const parsed = Math.round(Number(el.value));
      if (!Number.isFinite(parsed) || parsed < 1) return;
      const clamped = Math.max(1, Math.min(cur.maxFrames, parsed));
      el.value = String(clamped);
      if (cur.clip.transition) {
        const ops = buildTransitionOps({
          timeline: cur.timeline,
          clipId: cur.clip.id,
          kind: cur.clip.transition.kind,
          frames: clamped,
          ripple: cur.ripple,
        });
        if (ops.length > 0) cur.onDispatchOps(ops);
      }
    };
    el.addEventListener('change', onNativeChange);
    return () => el.removeEventListener('change', onNativeChange);
  }, [clip.id]);

  const readFrames = (): number => {
    const raw = Number(framesInputRef.current?.value ?? currentFrames);
    if (!Number.isFinite(raw) || raw < 1) return Math.min(maxFrames, defaultFrames);
    return Math.max(1, Math.min(maxFrames, Math.round(raw)));
  };

  const handleKindChange = (value: string) => {
    if (value === 'none') {
      const ops = buildClearTransitionOps(timeline, clip.id, ripple);
      if (ops.length > 0) onDispatchOps(ops);
      return;
    }
    const frames = readFrames();
    const ops = buildTransitionOps({
      timeline,
      clipId: clip.id,
      kind: value as TransitionKind,
      frames,
      ripple,
    });
    if (ops.length > 0) onDispatchOps(ops);
  };

  return (
    <div data-testid="timeline-transition-menu" className="flex flex-col gap-2 border-t border-border pt-2.5">
      <h3 className="type-caption font-semibold text-foreground">Transition</h3>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={kindId} className="type-caption text-muted-foreground">Type</label>
        <select
          id={kindId}
          aria-label="Transition kind"
          value={currentKind}
          disabled={!prevClip && !clip.transition}
          onChange={(ev) => handleKindChange(ev.currentTarget.value)}
          className={`${INSPECTOR_FIELD} h-7 focus-visible:ring-2 focus-visible:ring-ring`}
        >
          <option value="none">None</option>
          {TRANSITION_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={framesId} className="type-caption text-muted-foreground">Length (frames)</label>
        <input
          id={framesId}
          ref={framesInputRef}
          type="number"
          aria-label="Transition frames"
          min={1}
          max={maxFrames}
          defaultValue={currentFrames}
          disabled={!prevClip && !clip.transition}
          className={`${INSPECTOR_FIELD} h-7 w-16 text-right tabular-nums focus-visible:ring-2 focus-visible:ring-ring`}
        />
      </div>
    </div>
  );
}
