/**
 * Fixed-size, text-free voice presence using the Exec agent token.
 * Motion stays clipped inside immutable 48×112 geometry: mic RMS adds small
 * live modulation while state-driven layers keep PTT and agent speech alive.
 */
import { useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import type { SessionState } from '../../../platform/tauri/event-contract.js';
import { useCoreEvent } from '../../../components/hooks/index.js';

export interface AuraProps {
  state: SessionState;
  muted?: boolean;
  className?: string;
}

/** Animated energy that never changes the cluster's measured geometry. */
export function Aura({ state, muted = false, className = '' }: AuraProps): React.JSX.Element {
  const reducedMotion = useReducedMotion();
  const energyRef = useRef<HTMLSpanElement>(null);
  const listening = !muted && ['listening', 'ptt_capture', 'handsfree_locked'].includes(state);
  const speaking = !muted && state === 'speaking';
  const active = listening || speaking;
  const subdued = muted || state === 'error';

  useEffect(() => {
    const energy = energyRef.current;
    if (!energy || active) return;
    energy.style.transform = '';
    energy.style.filter = '';
  }, [active]);

  useCoreEvent('audio:level', ({ rms }) => {
    const energy = energyRef.current;
    if (!energy || !listening || reducedMotion) return;
    const level = Math.max(0, Math.min(1, rms));
    // RMS only modulates the internal composited layer; the 112×48 shell and
    // every neighboring control remain perfectly stationary.
    energy.style.transform = `scaleY(${1 + level * 0.075}) scaleX(${1 + level * 0.025})`;
    energy.style.filter = `brightness(${1 + level * 0.28})`;
  });

  const fieldMotion = reducedMotion
    ? undefined
    : speaking
      ? { x: [-8, 7, -4, -8], y: [5, -3, 2, 5], scaleX: [0.92, 1.08, 0.98, 0.92], scaleY: [0.76, 1.12, 0.88, 0.76] }
      : listening
        ? { x: [-5, 5, -2, -5], y: [3, -2, 1, 3], scaleX: [0.97, 1.05, 0.99, 0.97], scaleY: [0.88, 1.08, 0.96, 0.88] }
        : { x: [-3, 3, -3], y: [2, 0, 2], scaleX: [0.99, 1.02, 0.99], scaleY: [0.94, 1, 0.94] };
  const fieldDuration = speaking ? 1.55 : listening ? 2.35 : 6.4;

  return (
    <span
      className={
        `relative isolate inline-flex h-12 w-28 shrink-0 overflow-hidden rounded-full bg-aura-background ` +
        `[clip-path:inset(0_round_999px)] [-webkit-mask-image:-webkit-radial-gradient(white,black)] ` +
        `ring-1 ring-inset ring-white/[0.04] shadow-control ` +
        `transition-[opacity,box-shadow] duration-(--duration-fast) ${subdued ? 'opacity-55' : 'opacity-100'} ${className}`
      }
      aria-hidden="true"
    >
      <span
        ref={energyRef}
        className="absolute inset-0 origin-bottom transition-[filter] duration-(--duration-fast) will-change-transform"
      >
        {/* Main liquid field: state motion is always visible; RMS rides its parent. */}
        <motion.span
          className="absolute -inset-x-5 -bottom-4 h-[108%] rounded-[48%] bg-agent [mask-image:linear-gradient(to_top,black_0%,rgba(0,0,0,.9)_42%,transparent_88%)] [-webkit-mask-image:linear-gradient(to_top,black_0%,rgba(0,0,0,.9)_42%,transparent_88%)]"
          animate={fieldMotion}
          transition={{ duration: fieldDuration, ease: 'easeInOut', repeat: Infinity }}
        />

        {/* A second soft body crosses out of phase, making the edge feel fluid. */}
        <motion.span
          className="absolute -bottom-5 left-[5%] h-12 w-[88%] rounded-[48%] bg-agent/65 blur-[9px]"
          animate={
            reducedMotion
              ? undefined
              : {
                  x: speaking ? [-12, 12, -12] : [-7, 8, -7],
                  y: speaking ? [4, -5, 4] : [3, -2, 3],
                  scaleX: speaking ? [1.08, 0.86, 1.08] : [1.02, 0.94, 1.02],
                  opacity: active ? [0.5, 0.82, 0.5] : [0.34, 0.48, 0.34],
                }
          }
          transition={{ duration: speaking ? 1.25 : listening ? 1.9 : 5.2, ease: 'easeInOut', repeat: Infinity }}
        />

        {/* Small travelling highlight gives speech a readable left/right cadence. */}
        <motion.span
          className="absolute bottom-0 left-1/2 h-7 w-8 -translate-x-1/2 rounded-full bg-white/20 blur-md"
          animate={
            reducedMotion
              ? undefined
              : {
                  x: speaking ? [-34, 30, -22, -34] : listening ? [-22, 24, -22] : [-12, 12, -12],
                  y: speaking ? [5, -3, 2, 5] : [4, 0, 4],
                  opacity: active ? [0.16, 0.42, 0.16] : [0.08, 0.16, 0.08],
                }
          }
          transition={{ duration: speaking ? 1.4 : listening ? 2.15 : 5.8, ease: 'easeInOut', repeat: Infinity }}
        />
      </span>

      {/* Dark cap preserves the compact black-to-energy silhouette. */}
      <span className="absolute inset-x-0 top-0 h-[54%] bg-[linear-gradient(to_bottom,#020204_8%,rgba(2,3,7,.84)_48%,transparent)]" />
      <span className="absolute inset-0 rounded-full bg-[linear-gradient(112deg,rgba(255,255,255,.055),transparent_34%,transparent_72%,rgba(255,255,255,.035))]" />
    </span>
  );
}
