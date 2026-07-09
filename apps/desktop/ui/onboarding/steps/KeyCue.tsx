/**
 * KeyCue — a voice-key gesture drawn as keycaps that LIGHT UP the instant each
 * physical key is actually pressed.
 * Why: the tutorials teach a gesture by making the user do it live; the caps
 * must give instant "yes — that's the key" feedback per key. The hands-free
 * chord lights one cap at a time (right Option, then right Command), so the user
 * learns the order, not just the end state.
 * How it fits: fn_key.rs → voicekeys:changed → useVoiceKeys() in the tutorials →
 * the `held` map here; each cap lights when its own key is down. Highlight is the
 * primary accent (periwinkle) for both tutorials.
 */
import { Fragment, type JSX } from 'react';

/** Which physical voice-modifier a cap represents (keys of the held map). */
export type CapKey = 'right_option' | 'right_command';

/** One physical key: the mac glyph, its human name, and which held flag lights it. */
export interface Cap {
  /** mac modifier glyph, e.g. '⌥' or '⌘'. */
  symbol: string;
  /** spoken name, e.g. 'right Option'. */
  label: string;
  /** which `held` flag lights this cap. */
  key: CapKey;
}

// Lit style spelled out in full (Tailwind only emits classes it can see in
// source). Primary accent = periwinkle, the same for both tutorials.
const LIT = 'border-accent-agent text-accent-agent bg-accent-agent/10 scale-105';

/**
 * A row of keycaps for one gesture. Each cap lights when `held[cap.key]` is
 * true, so the hands-free chord fills in one key at a time. Smaller than a
 * physical key; the scale bump + color transition ride --dur-fade so they honor
 * reduced-motion, and `scale` is named in the transition because Tailwind v4
 * sets the standalone `scale` property (not `transform`).
 */
export function KeyCue({
  combo,
  held,
}: {
  combo: Cap[];
  held: { right_option: boolean; right_command: boolean };
}): JSX.Element {
  const base =
    'flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-xs ' +
    'transition-[color,border-color,background-color,scale] duration-(--dur-fade) ease-resize ';
  return (
    <div className="flex items-center gap-2" aria-hidden="true">
      {combo.map((c, i) => (
        <Fragment key={c.label}>
          {i > 0 && <span className="text-text-dim">+</span>}
          <kbd className={base + (held[c.key] ? LIT : 'border-stroke text-text-primary')}>
            <span className="text-[1.15em] leading-none">{c.symbol}</span>
            {c.label}
          </kbd>
        </Fragment>
      ))}
    </div>
  );
}

/** The two gestures Vox teaches, spelled once so both tutorials and any future
 * cheat-sheet read from the same source. */
export const PTT_COMBO: Cap[] = [{ symbol: '⌥', label: 'right Option', key: 'right_option' }];
export const HANDSFREE_COMBO: Cap[] = [
  { symbol: '⌥', label: 'right Option', key: 'right_option' },
  { symbol: '⌘', label: 'right Command', key: 'right_command' },
];
