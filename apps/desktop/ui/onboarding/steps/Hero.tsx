/**
 * Hero — wizard step 1 (report Flow A): the pitch panel.
 * Renders: the centered "Speak. It does." hero — the one place the display face
 * goes big, establishing the glass-and-accent language before the pill exists.
 * How it fits: Wizard keeps it mounted; `active` only flips stepClass
 * (classnames.ts shows exactly one step; onboarding.css plays its entry animation).
 */
import { KBD, stepClass } from '../classnames';

/** Step 1 panel; no live data — purely establishes tone and the summon idea. */
export function Hero({ active }: { active: boolean }): React.JSX.Element {
  return (
    <section className={stepClass(active)} data-step="0">
      {/* 44px display face — the wizard's one big-type moment; italic accent in
          agent periwinkle = the agent's voice (report §4.2). */}
      <h1 className="m-0 font-display text-[44px] font-normal leading-[1.15]">
        Speak. <em className="italic text-agent">It does.</em>
      </h1>
      {/* Three deliberate lines (hard breaks, not auto-wrap): the pitch, the
          payoff, the promise — each on its own row. Wide measure so line 1
          doesn't itself re-wrap; STEP_LEAD's 46ch would split it. */}
      <p className="m-0 max-w-[60ch] text-muted-foreground type-caption">
        Hold <kbd className={KBD}>right Option</kbd> anywhere, say the thing, and Exec does it <br />
        you never leave what you were working on.
        Three quick steps and you&rsquo;re set.
      </p>
    </section>
  );
}
