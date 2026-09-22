import { useCallback, useEffect, useRef } from 'react';

import type { HarnessModelEffort } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { modelEffortLabel } from '../model/model-effort.js';

export interface EffortMeterProps {
  /** The vendor-reported ladder, low to high, in the order it was reported. */
  efforts: readonly HarnessModelEffort[];
  /** Index of the currently selected rung within `efforts`. */
  activeIndex: number;
  /** Called with the clamped index the user lands on. */
  onSelect: (index: number) => void;
  /** Accessible name for the slider. */
  label: string;
}

/** Diameter of the round handle, in pixels; the track is exactly as tall so the
 *  handle stays fully seated on the fill with no blue peeking around it. */
const THUMB = 24;
/** Fraction of the way along the ladder each rung sits (0 at low, 1 at max). */
export function rungFraction(index: number, count: number): number {
  if (count <= 1) return 1;
  return index / (count - 1);
}

/** Nearest rung to a pointer at `clientX`, mapped through the handle's own travel. */
export function indexFromPointer(clientX: number, rect: DOMRect, count: number): number {
  if (count <= 1) return 0;
  const travel = Math.max(1, rect.width - THUMB);
  const ratio = (clientX - rect.left - THUMB / 2) / travel;
  return Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))));
}

export type EffortSurgeTier = 'light' | 'standard' | 'bright';

/**
 * Categorizes the energy tier when increasing effort:
 * - 'light': up to Medium (calm, lighter luminescence);
 * - 'standard': Medium to High / Extra High (balanced smooth surge);
 * - 'bright': Extra High to Ultra / Max (intense thunder beam & radiance).
 */
export function getEffortSurgeTier(
  clampedIndex: number,
  count: number,
  effortId: string | undefined,
): EffortSurgeTier {
  const id = (effortId ?? '').toLowerCase();
  if (id === 'ultra' || id === 'max' || (count >= 4 && clampedIndex === count - 1)) {
    return 'bright';
  }
  if (id === 'low' || id === 'minimal' || id === 'none' || id === 'xlow' || id === 'medium') {
    return 'light';
  }
  if (count <= 3 && clampedIndex <= 1) {
    return 'light';
  }
  return 'standard';
}

/**
 * A stepped reasoning-effort control drawn as one thick pill slider.
 *
 * The filled portion is the effort spent and a round handle rides its leading
 * edge; a drifting halftone of dots gathers under the handle so the spent effort
 * reads as charged and in motion. Snapping to the vendor ladder keeps every stop
 * a real rung, and the whole pill is one `role="slider"`, so a keyboard walks the
 * same ladder a pointer drags. See the `.effort-fill` / `.effort-dots` rules.
 */
export function EffortMeter({
  efforts,
  activeIndex,
  onSelect,
  label,
}: EffortMeterProps): React.JSX.Element {
  const count = efforts.length;
  const clamped = Math.max(0, Math.min(count - 1, activeIndex));
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  // The previous index lags one commit behind render, so a raise or lower is
  // known here without extra state. Stepping up fires the surge, bloom, and
  // elastic squash-and-stretch pop; stepping down fires a calm damped dip.
  // The `clamped` key on animated nodes remounts them so keyframes replay cleanly.
  const prevIndexRef = useRef(clamped);
  const increasing = clamped > prevIndexRef.current;
  const decreasing = clamped < prevIndexRef.current;
  useEffect(() => {
    prevIndexRef.current = clamped;
  }, [clamped]);

  const surgeTier = getEffortSurgeTier(clamped, count, efforts[clamped]?.id);
  const isUltra = surgeTier === 'bright';

  const pick = useCallback((clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    onSelect(indexFromPointer(clientX, rect, count));
  }, [count, onSelect]);

  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    let next = clamped;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = clamped + 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = clamped - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else return;
    event.preventDefault();
    onSelect(Math.max(0, Math.min(count - 1, next)));
  }, [clamped, count, onSelect]);

  const fraction = rungFraction(clamped, count);
  // The handle centre travels the inset band so its round edge never spills past
  // the pill's rounded ends. The fill runs all the way to the handle's trailing
  // edge, so the handle always sits fully on the fill and is capped cleanly at
  // the leading edge rather than leaving a rounded sliver poking out beside it.
  const thumbLeft = `calc(${THUMB / 2}px + (100% - ${THUMB}px) * ${fraction})`;
  const fillWidth = `calc(${THUMB}px + (100% - ${THUMB}px) * ${fraction})`;

  const minLabel = modelEffortLabel(efforts[0]?.id ?? '');
  const maxLabel = modelEffortLabel(efforts[count - 1]?.id ?? '');

  return (
    <div className="select-none">
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, count - 1)}
        aria-valuenow={clamped}
        aria-valuetext={modelEffortLabel(efforts[clamped]?.id ?? '')}
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => {
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          pick(e.clientX);
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) pick(e.clientX);
        }}
        onPointerUp={(e) => {
          draggingRef.current = false;
          e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        style={{ height: THUMB }}
        className="effort-track relative w-full cursor-pointer touch-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        {/* Physical stepping notches along the track: détente stations */}
        {count > 1 && (
          <div className="pointer-events-none absolute inset-0 flex items-center">
            {Array.from({ length: count }, (_, i) => {
              const notchFraction = rungFraction(i, count);
              const notchLeft = `calc(${THUMB / 2}px + (100% - ${THUMB}px) * ${notchFraction})`;
              const isPassed = i < clamped;
              const isCurrent = i === clamped;
              return (
                <div
                  key={i}
                  className="absolute -translate-x-1/2"
                  style={{ left: notchLeft }}
                >
                  <div
                    className={
                      'h-1.5 w-1.5 rounded-full transition-all duration-500 '
                      + (isCurrent
                        ? 'opacity-0'
                        : isPassed
                          ? 'scale-100 bg-white/60 shadow-[0_0_2px_rgba(255,255,255,0.6)]'
                          : 'scale-75 bg-black/15 shadow-[0_0.5px_0_rgba(255,255,255,0.8)] dark:bg-white/20 dark:shadow-none')
                    }
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* Spent effort. The dot halftone lives inside so it is clipped to the fill. */}
        <div
          className={
            'effort-fill absolute inset-y-0 left-0 overflow-hidden rounded-full bg-primary'
            + (isUltra ? ' effort-fill-ultra' : '')
          }
          style={{ width: fillWidth, willChange: 'width' }}
        >
          <div className="effort-dots pointer-events-none absolute inset-0 text-white/35" />
          {/* Power surge and luminescence bloom on each step up */}
          {increasing && (
            <>
              <div
                key={`bloom-${clamped}`}
                className={`effort-fill-bloom effort-fill-bloom-${surgeTier} pointer-events-none absolute inset-0 rounded-full`}
              />
              <div
                key={`surge-${clamped}`}
                className={`effort-surge effort-surge-${surgeTier} pointer-events-none absolute inset-0 rounded-full`}
              />
            </>
          )}
        </div>

        {/* Round handle riding the leading edge. The positioner glides its `left`
            on the same spring curve as the fill width, so the two never detach. */}
        <div
          className="effort-handle pointer-events-none absolute top-1/2"
          style={{
            width: THUMB,
            height: THUMB,
            left: thumbLeft,
            transform: 'translate(-50%, -50%)',
            willChange: 'left',
          }}
        >
          {/* Concentric tactile shockwave ripple on step up */}
          {increasing && (
            <div
              key={`ripple-${clamped}`}
              className="effort-handle-ripple pointer-events-none absolute inset-0 rounded-full"
            />
          )}
          <div
            key={`disc-${clamped}`}
            className={
              'effort-handle-disc relative flex h-full w-full items-center justify-center rounded-full '
              + (isUltra ? 'effort-handle-ultra ' : '')
              + (increasing ? 'effort-handle-pop' : decreasing ? 'effort-handle-dip' : '')
            }
          >
            {/* Precision tactile core pip indicating charged capacity */}
            <div
              className={
                'h-1.5 w-1.5 rounded-full transition-all duration-500 '
                + (isUltra
                  ? 'scale-125 bg-primary'
                  : surgeTier === 'standard'
                    ? 'scale-110 bg-primary/80'
                    : 'scale-100 bg-primary/50')
              }
            />
          </div>
        </div>
      </div>
      <div className="mt-1.5 flex items-center justify-between type-hint normal-case tracking-normal text-muted-foreground">
        <span className={`truncate transition-colors duration-300 ${clamped === 0 ? 'font-medium text-foreground' : ''}`}>
          {minLabel}
        </span>
        <span className={`truncate transition-colors duration-300 ${isUltra ? 'font-medium text-[#4e5cd9] dark:text-primary' : clamped === count - 1 ? 'font-medium text-foreground' : ''}`}>
          {maxLabel}
        </span>
      </div>
    </div>
  );
}
