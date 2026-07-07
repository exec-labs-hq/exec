/**
 * WaveformView — React face of the imperative shared/waveform.ts meter.
 * Renders: the 16-bar "I can hear you" heartbeat in the pill's listening /
 * ptt_capture / handsfree_locked / speaking faces (S2–S5) and the hub
 * composer's live-session meter.
 * Why: audio:level ticks at 30 Hz — pushing that through setState would be 30
 * re-renders/sec, blowing the 60fps-on-fanless budget (report §10). So levels
 * BYPASS React entirely: the component mounts the imperative waveform once and
 * pipes events straight into it through refs. React only touches the
 * low-frequency knobs (mount, tint, freeze/resume).
 * How it fits: audio:level → useCoreEvent → wave.setLevels() → 30fps rAF →
 * scaleY per bar. Never a per-tick render, never a layout/paint animation.
 */
import { useEffect, useRef } from 'react';
import { createWaveform, type Waveform } from '../waveform.js';
import { useCoreEvent } from './use-core-event.js';

/** Knobs for one mounted meter — everything else arrives via audio:level. */
export interface WaveformViewProps {
  /** tokens.css var name tinting the bars, e.g. '--accent-listen' (ember) or
   * '--accent-speak' — color semantics stay in CSS variables, not JS. */
  colorVar: string;
  /** false freezes the rAF loop holding the last frame (thinking face,
   * barge-in flush); true/omitted keeps it animating. */
  active?: boolean;
  /** Bar count; defaults to waveform.ts's 16 (the core ships ≤16 peak bands). */
  barCount?: number;
  /** Passed through to the host div because the existing per-window CSS keys
   * on the container (`#wave` sizing/transitions in overlay.css) — the visual
   * contract lives on the element the caller names, not in this module. */
  id?: string;
  /** Same passthrough for class-keyed hosts (`.composer-wave` in hub.css). */
  className?: string;
}

/**
 * Mount a scaleY-only 16-bar meter that feeds itself from audio:level.
 * Levels deliberately never enter React state — see the file header.
 */
export function WaveformView({
  colorVar,
  active = true,
  barCount,
  id,
  className,
}: WaveformViewProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const waveRef = useRef<Waveform | null>(null);

  // Create/destroy the imperative meter. Declared first so the effects below
  // (which run in declaration order) always see waveRef populated. barCount is
  // a construction-time choice in waveform.ts, so changing it rebuilds.
  // StrictMode's dev double-mount is safe: destroy() then a fresh create.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const wave = createWaveform(host, barCount);
    waveRef.current = wave;
    return () => {
      waveRef.current = null;
      wave.destroy();
    };
  }, [barCount]);

  // 30 Hz mic energy → imperative setLevels. This is the perf-critical path:
  // no setState, no render, just a ref call the rAF loop reads next frame.
  useCoreEvent('audio:level', ({ rms, peaks }) => {
    waveRef.current?.setLevels(rms, peaks);
  });

  // Tint + freeze/resume are low-frequency prop mirrors — effects are fine.
  // barCount stays in the deps so a rebuilt instance is re-tinted/re-frozen.
  useEffect(() => {
    waveRef.current?.setColor(colorVar);
  }, [colorVar, barCount]);
  useEffect(() => {
    if (active) waveRef.current?.resume();
    else waveRef.current?.freeze();
  }, [active, barCount]);

  // Bars are decorative — screen readers get the state text, not 16 spans.
  return <div ref={hostRef} id={id} className={className} aria-hidden="true" />;
}
