import { PillLoader } from '../../../components/PillLoader.js';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { HOLD_TO_LOCK_MS } from '../../../../../../packages/core/src/voice-input/talkKeys.js';
import { KEEP_HOLDING } from '../model/talk-key-lines.js';
import type { BarsState } from './VoiceBars.js';

/**
 * A quick push-to-talk press hears speech within this, so it never shows the ring; only someone
 * holding on in silence sees it fill, and it closes into the sealed clasp when the host locks.
 */
const RING_DELAY_MS = 450;
const LOCK_TIMING = {
  '--voice-lock-delay': `${RING_DELAY_MS}ms`,
  '--voice-lock-fill': `${HOLD_TO_LOCK_MS - RING_DELAY_MS}ms`,
} as React.CSSProperties;

const SIZES = { lg: 'size-10', md: 'size-8', sm: 'size-7' } as const;
const PILL_SIZES = { lg: 16, md: 13, sm: 12 } as const;
const BOT_SIZES = { lg: 'lg', md: 'md', sm: 'xs' } as const;

/**
 * Shared 100x100 SVG ring track so the hold-to-lock sweep and the locked ring share one radius and
 * optically matched stroke weight across 28px (`sm`), 32px (`md`), and 40px (`lg`).
 */
const RING_CENTER = 50;
const RING_RADIUS = 47;
const RING_STROKE: Readonly<Record<keyof typeof SIZES, number>> = { lg: 4.8, md: 5.5, sm: 5.8 };

/**
 * Sealed ring arc: starts at 82 deg (just past 6 o'clock) and sweeps 80% clockwise to 10 deg
 * (just below 3 o'clock), leaving a symmetric 72 deg opening around the 4:30 padlock clasp.
 */
const SEALED_START_DEG = 82;
const SEALED_ARC = 80;
const SEALED_GAP = 100 - SEALED_ARC;

const CLASP = {
  cx: 84,
  bodyTop: 80,
  bodyWidth: 21,
  bodyHeight: 15.5,
  bodyRadius: 4.4,
  shackleRadius: 5.4,
  shackleArchY: 76.2,
  shackleStroke: 3.8,
  keyholeRadius: 2.25,
} as const;

/** Precomputed once: solid padlock silhouette with an even-odd transparent keyhole cutout. */
const CLASP_PATHS = (() => {
  const x = CLASP.cx - CLASP.bodyWidth / 2;
  const y = CLASP.bodyTop;
  const w = CLASP.bodyWidth;
  const h = CLASP.bodyHeight;
  const r = CLASP.bodyRadius;
  const ky = y + h / 2;
  const kr = CLASP.keyholeRadius;
  const sr = CLASP.shackleRadius;
  const shackle =
    `M${CLASP.cx - sr} ${y + 0.5}V${CLASP.shackleArchY}`
    + `A${sr} ${sr} 0 0 1 ${CLASP.cx + sr} ${CLASP.shackleArchY}V${y + 0.5}`;
  const body =
    `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}`
    + `V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}`
    + `H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}`
    + `V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
    + `M${CLASP.cx - kr} ${ky}A${kr} ${kr} 0 1 0 ${CLASP.cx + kr} ${ky}`
    + `A${kr} ${kr} 0 1 0 ${CLASP.cx - kr} ${ky}Z`;
  return { shackle, body };
})();

export interface VoiceStatusMarkProps {
  bars: BarsState;
  size: keyof typeof SIZES;
  /** Held in silence: the ring fills toward the lock. */
  arming?: boolean;
  /** Hands-free is on: the ring stays sealed around the circle with a padlock clasp. */
  locked?: boolean;
  /** What was just said was not heard: the circle turns to a warning. */
  unheard?: boolean;
  /** The call or summon failed: the circle turns to an alert tone. */
  error?: boolean;
  className?: string;
  /** Only an explicit bot destination replaces the shared Voice mascot. */
  botPreset?: string;
}

/** The call's animated bot or shared mascot, with the existing hold-to-lock ring and clasp. */
export function VoiceStatusMark({
  bars, size, arming = false, locked = false, unheard = false, error = false, className = '', botPreset,
}: VoiceStatusMarkProps): React.JSX.Element {
  const tone = error ? 'bg-danger/15 text-danger' : unheard ? 'bg-warning/15 text-warning' : bars === 'resting' ? 'bg-muted text-muted-foreground' : 'bg-primary/15 text-primary';
  const strokeWidth = RING_STROKE[size];
  return (
    <span className={`relative flex shrink-0 items-center justify-center rounded-pill ${SIZES[size]} ${tone} ${className}`} style={LOCK_TIMING}>
      {botPreset === undefined ? <PillLoader size={PILL_SIZES[size]} />
        : <BotAvatar preset={botPreset} size={BOT_SIZES[size]} animated />}
      {arming && !locked ? (
        <svg className="voice-lock-ring pointer-events-none absolute inset-0 -rotate-90" viewBox="0 0 100 100" aria-hidden="true" data-testid="voice-lock-ring">
          <circle cx={RING_CENTER} cy={RING_CENTER} r={RING_RADIUS} fill="none" strokeWidth={strokeWidth} className="stroke-primary/20" />
          <circle cx={RING_CENTER} cy={RING_CENTER} r={RING_RADIUS} fill="none" strokeWidth={strokeWidth} strokeLinecap="round" pathLength={100} className="voice-lock-progress stroke-primary" />
        </svg>
      ) : null}
      {locked ? (
        <svg
          role="img"
          aria-label="Hands-free"
          data-testid="voice-lock"
          viewBox="0 0 100 100"
          className="pointer-events-none absolute inset-0 size-full overflow-visible text-primary"
        >
          <circle
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            transform={`rotate(${SEALED_START_DEG} ${RING_CENTER} ${RING_CENTER})`}
            fill="none"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${SEALED_ARC} ${SEALED_GAP}`}
            className="voice-lock-seal stroke-primary"
          />
          <g className="voice-lock-clasp">
            <path d={CLASP_PATHS.shackle} fill="none" stroke="currentColor" strokeWidth={CLASP.shackleStroke} strokeLinecap="round" />
            <path d={CLASP_PATHS.body} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
          </g>
        </svg>
      ) : null}
    </span>
  );
}

/**
 * The call's status word. While held in silence, `KEEP_HOLDING` crossfades in after the same beat as
 * the ring, in the same place, so a quick press never sees the word change.
 */
export function VoiceStatusLine({ text, arming, className }: { text: string; arming: boolean; className: string }): React.JSX.Element {
  return (
    <span role="status" aria-live="polite" className={`grid min-w-0 type-caption font-medium ${className}`} style={LOCK_TIMING}>
      <span className={`col-start-1 row-start-1 truncate ${arming ? 'voice-lock-away' : ''}`}>{text}</span>
      {arming ? <span aria-hidden="true" className="voice-lock-hint col-start-1 row-start-1 truncate">{KEEP_HOLDING}</span> : null}
    </span>
  );
}
