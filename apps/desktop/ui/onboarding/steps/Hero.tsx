/**
 * Hero — wizard step 1 (report Flow A): the pitch panel.
 * Renders: the static "Speak. It does." hero — the one place the display face
 * goes big, establishing the glass-and-accent language before the pill exists.
 * How it fits: Wizard keeps it mounted; `active` only flips stepClass
 * (classnames.ts shows exactly one step; onboarding.css plays its entry
 * animation via .step-in).
 */
import { KBD, stepClass } from '../classnames';

/** Step 1 panel; no live data — purely establishes tone and the ⌥Space idea. */
export function Hero({ active }: { active: boolean }): React.JSX.Element {
  return (
    <section className={stepClass(active)} data-step="0">
      {/* 44px display face — the wizard's one big-type moment; italic accent
          in agent periwinkle = the agent's voice (report §4.2). */}
      <h1 className="m-0 font-display text-[44px] font-normal leading-[1.15]">
        Speak. <em className="italic text-accent-agent">It does.</em>
      </h1>
      {/* 42ch cap keeps the sub-line a comfortable reading measure. */}
      <p className="m-0 max-w-[42ch] text-text-dim type-caption">
        Tap <kbd className={KBD}>⌥Space</kbd> anywhere, say the thing, and Vox does it — you never
        leave what you were working on.
      </p>
    </section>
  );
}
