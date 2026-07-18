/**
 * classnames.ts — the onboarding window's shared Tailwind class strings.
 * Why: the four step panels must stay visually identical — same centered
 * column, same title/lead rhythm, same card and button silhouettes. Inlining
 * the long utility strings in five files invites drift, so every string worn by
 * more than one step lives here exactly once.
 * How it fits: Wizard.tsx + steps/*.tsx import these and append per-state
 * modifiers; onboarding.css keeps only what utilities can't express (the page
 * shell and the step-in keyframes).
 */

/**
 * One wizard step panel. Inactive panels stay mounted but display:none so their
 * in-progress view state (a granted-permission row, a latched "you did it")
 * survives Back/Next. The active panel becomes ONE centered column — every step
 * shares this exact alignment so nothing shifts between steps — and replays the
 * entry animation via `step-in` (@keyframes live in onboarding.css).
 */
export function stepClass(active: boolean): string {
  return active
    ? 'flex flex-1 min-h-0 flex-col items-center justify-center gap-6 text-center step-in'
    : 'hidden';
}

/** Step heading — display face at conversational size (26px). The hero on step
 * 1 is the only place it goes bigger. */
export const STEP_TITLE = 'm-0 font-display text-[26px] font-normal leading-tight';

/** The one-line lead under a title; 46ch keeps it a comfortable measure, and
 * text-balance evens the wrap so no word gets orphaned onto its own line. */
export const STEP_LEAD = 'm-0 max-w-[46ch] text-balance text-muted-foreground type-caption';

/** Interactive "stage" card (the two tutorials): a fixed-width glass panel so
 * the keycaps / waveform / conversation panel sit in a stable frame that never
 * reflows as text streams. Wider than the other steps to give the transcript a
 * comfortable measure. */
export const CARD =
  'flex w-full max-w-[480px] flex-col items-center gap-4 rounded-card border border-border ' +
  'p-6 text-center shadow-panel';

/** The conversation panel inside a tutorial card: an inset, fixed-height,
 * scrollable box holding the live transcript + AI reply. The faint inset + top
 * hairline set it apart from the centered header, so the left/right chat bubbles
 * read as deliberate. Fixed height range → the card never grows as text streams. */
export const CONVO_PANEL =
  'w-full flex flex-col gap-2 min-h-[96px] max-h-[180px] overflow-y-auto ' +
  'rounded-xl border border-border bg-black/10 p-3 text-left';

/** One chat bubble. `BUBBLE_USER` (right, periwinkle tint) = what you said;
 * `BUBBLE_VOX` (left, neutral surface) = Vox's reply. Full strings, no interp. */
const BUBBLE = 'max-w-[82%] rounded-2xl px-3 py-1.5 type-caption leading-snug text-foreground';
export const BUBBLE_USER = `${BUBBLE} bg-agent/15 rounded-br-md`;
export const BUBBLE_VOX = `${BUBBLE} border border-border bg-white/5 rounded-bl-md`;

/** Empty-state hint filling the conversation panel before the first utterance. */
export const CONVO_HINT =
  'flex flex-1 items-center justify-center text-center type-caption text-muted-foreground';

/** Inline keycap — mono face at 0.9em inside a hairline 6px chip (used in prose;
 * the big lit keycaps in the tutorials are the KeyCue component). */
export const KBD = 'rounded-md border border-border px-1.5 py-px font-mono text-[0.9em]';

/**
 * Capsule button — same silhouette family as the pill (border-radius ≈ full).
 * Hover dims, disabled dims harder; both ride --duration-fast so reduced-motion
 * zeroes them with everything else.
 */
export const BTN =
  'cursor-pointer appearance-none rounded-full border border-border bg-transparent ' +
  'px-4 py-[7px] text-foreground transition-opacity duration-(--duration-fast) ease-standard ' +
  'hover:opacity-85 disabled:cursor-default disabled:opacity-30';

/** Accent variant for the single "Finish setup" CTA — periwinkle border+text
 * because finishing hands the floor to the agent. */
export const BTN_PRIMARY = `${BTN} border-agent text-agent`;
