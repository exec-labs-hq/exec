import { useEffect, useRef } from 'react';

import { on } from '../../../platform/tauri/events.js';

const envelope = [4, 8, 13, 10, 17, 22, 15, 10, 14, 7, 4];
const wave = envelope.map((height, index) => `M${2 + index * 4} ${12 - height / 2}v${height}`).join(' ');
const REST_HEIGHT = 0.15;

/** The silhouette follows mic energy; the text beside it carries the accessible call state. */
export function VoiceWaveform({ listening, className = 'h-6 w-11' }: { listening: boolean; className?: string }): React.JSX.Element {
  const bars = useRef<SVGGElement>(null);
  useEffect(() => {
    const element = bars.current;
    if (!listening || element === null) return;
    let active = true;
    let previousHeight = REST_HEIGHT;
    let unsubscribe: (() => void) | undefined;
    void on('audio:level', ({ rms }) => {
      if (!active || !Number.isFinite(rms)) return;
      // Speech usually occupies the quiet end of RMS. Lift those levels and let the browser
      // interpolate between samples, with a slower release across gaps between syllables.
      const height = REST_HEIGHT + (1 - REST_HEIGHT) * Math.sqrt(Math.min(1, Math.max(0, rms)));
      if (height === previousHeight) return;
      element.style.transitionDuration = height > previousHeight ? 'var(--duration-fast)' : 'var(--duration-medium)';
      element.style.transform = `scaleY(${height})`;
      previousHeight = height;
    }).then((stop) => {
      if (active) unsubscribe = stop;
      else stop();
    }).catch(() => undefined);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [listening]);

  return (
    <svg aria-hidden="true" viewBox="0 0 44 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
      className={`${className} shrink-0 ${listening ? 'text-success' : 'text-muted-foreground/50'}`}>
      {listening ? (
        <g ref={bars} className="origin-center transition-transform ease-standard motion-reduce:transition-none"
          style={{ transform: `scaleY(${REST_HEIGHT})` }}>
          <path d={wave} vectorEffect="non-scaling-stroke" />
        </g>
      ) : <path d="M2 12h40" strokeDasharray="0 4" />}
    </svg>
  );
}
