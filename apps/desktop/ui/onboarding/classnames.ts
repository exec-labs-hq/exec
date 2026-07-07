/**
 * classnames.ts — the onboarding window's shared Tailwind class strings.
 * Why: the four step panels, three step titles, two tutorial cards, three
 * keycaps and six buttons must stay visually identical; inlining the same long
 * utility string in five files invites drift, so each old onboarding.css rule
 * that more than one component wore lives here exactly once (values ported
 * verbatim — this was a port, not a redesign).
 * How it fits: Wizard.tsx + steps/*.tsx import these and append their
 * per-state modifiers; onboarding.css keeps only what utilities can't express
 * (html/body shell, the step-in keyframes, the lock-ring pseudo-elements).
 */

/**
 * One wizard step panel. Inactive panels stay mounted but display:none — their
 * in-progress view state (deferred screen row, the "you did it" check) must
 * survive Back/Next. The active panel becomes the centered flex column and
 * replays the entry animation via `step-in` (animation shorthand + keyframes
 * kept in onboarding.css — @keyframes don't port to utilities).
 */
export function stepClass(active: boolean): string {
  return active ? 'flex flex-1 min-h-0 flex-col justify-center gap-4 step-in' : 'hidden';
}

/** Step heading — the display face at conversational size (26px); the hero on
 * step 1 is the only place it goes bigger. */
export const STEP_TITLE = 'm-0 font-display text-[26px] font-normal';

/** Tutorial card (steps 3–4): hairline border + panel shadow makes the
 * translucent surface read as glass on busy wallpaper. */
export const CARD =
  'flex flex-col items-center gap-4.5 rounded-card border border-stroke p-6 ' +
  'text-center shadow-panel';

/** Inline keycap (⌥Space) — mono face at 0.9em inside a hairline 6px chip. */
export const KBD = 'rounded-md border border-stroke px-1.5 py-px font-mono text-[0.9em]';

/**
 * Capsule button — same silhouette family as the pill (the old rule's
 * border-radius:999px ≈ rounded-full). Hover dims, disabled dims harder; both
 * ride --dur-fade so reduced-motion zeroes them with everything else.
 * Preflight already gives buttons font:inherit + transparent background; the
 * explicit repeats keep the old rule's contract visible at the call sites.
 */
export const BTN =
  'cursor-pointer appearance-none rounded-full border border-stroke bg-transparent ' +
  'px-4 py-[7px] text-text-primary transition-opacity duration-(--dur-fade) ease-resize ' +
  'hover:opacity-85 disabled:cursor-default disabled:opacity-30';

/** Accent variant for the single "Finish setup" CTA — periwinkle border+text
 * because finishing hands the floor to the agent. */
export const BTN_PRIMARY = `${BTN} border-accent-agent text-accent-agent`;
