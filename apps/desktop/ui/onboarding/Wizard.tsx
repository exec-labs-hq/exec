/**
 * Wizard — the onboarding window's 4-step machine (report Flow A):
 * hero → permission ladder → tutorial Mode 1 → tutorial Mode 2.
 * Why: the product is invisible by design; without this walkthrough a new user
 * never learns the ⌥Space ceremony or grants the permissions that make it work.
 * How it fits: step index (persisted view state) → which step panel shows
 * (stepClass in classnames.ts);
 * live core data flows into the step components (perms:changed → ladder,
 * audio:level → waveform, state:changed → check + lock ring); done →
 * openHub('live'). The step machine is pure VIEW state (which panel is
 * visible), not session state — keeping it client-side honors the
 * zero-logic rule; the FSM stays in Rust.
 */
import { useState } from 'react';
import { BTN } from './classnames';
import { Hero } from './steps/Hero';
import { PermissionLadder } from './steps/PermissionLadder';
import { TutorialTap } from './steps/TutorialTap';
import { TutorialHold } from './steps/TutorialHold';

const STEP_COUNT = 4;

/** localStorage key — report Flow A: progress is saved if you quit mid-setup. */
const STEP_KEY = 'vox.onboarding.step';

/** Restore the saved step, rejecting anything outside 0..STEP_COUNT-1 so a
 * corrupted value can never strand the wizard on a panel that doesn't exist. */
function readSavedStep(): number {
  const raw = Number(localStorage.getItem(STEP_KEY));
  return Number.isInteger(raw) && raw >= 0 && raw < STEP_COUNT ? raw : 0;
}

/**
 * The whole wizard: four always-mounted step panels + the prev/dots/next nav.
 * All four sections stay mounted (stepClass hides inactive ones with `hidden`,
 * exactly like the old .step display:none) so in-progress view state
 * — the deferred screen row, the "you did it" check — survives Back/Next.
 */
export function Wizard(): React.JSX.Element {
  const [step, setStep] = useState(readSavedStep);

  /** Move the wizard; clamping means stray clicks can never strand the view. */
  const goTo = (next: number): void => {
    const clamped = Math.min(Math.max(next, 0), STEP_COUNT - 1);
    localStorage.setItem(STEP_KEY, String(clamped)); // progress survives quit
    setStep(clamped);
  };

  return (
    /* Wizard frame: fills the window (size comes from Rust) — column with the
       nav row pinned at the bottom; 40/44/24 padding per the old .wizard rule. */
    <main className="flex h-full flex-col pt-10 px-11 pb-6">
      <Hero active={step === 0} />
      <PermissionLadder active={step === 1} />
      <TutorialTap active={step === 2} />
      <TutorialHold active={step === 3} />

      {/* Prev / dots / next — pure view chrome. */}
      <nav className="flex items-center justify-between pt-5">
        <button
          className={`${BTN} type-button`}
          disabled={step === 0}
          onClick={() => goTo(step - 1)}
        >
          Back
        </button>
        <Dots step={step} />
        {/* Last step ends with its own "Finish setup" button; `invisible` (not
            unmounting) keeps the nav row from re-flowing. */}
        <button
          className={`${BTN} type-button${step === STEP_COUNT - 1 ? ' invisible' : ''}`}
          onClick={() => goTo(step + 1)}
        >
          Next
        </button>
      </nav>
    </main>
  );
}

/** Progress dots keyed off the current step; count lives beside STEP_COUNT so
 * the row can never drift from the number of panels. */
function Dots({ step }: { step: number }): React.JSX.Element {
  // 7px dots; the active one brightens to agent periwinkle and grows slightly,
  // riding --dur-fade so the hop honors reduced-motion (old .dot/.dot--active).
  const dot =
    // transition-[opacity,scale]: Tailwind v4 scale-* utilities set the standalone
    // `scale` property, not `transform`, so `scale` must be listed explicitly here
    // or the grow/shrink snaps while only opacity animates.
    'size-[7px] rounded-full transition-[opacity,scale] duration-(--dur-fade) ease-resize';
  return (
    <div className="flex gap-2" aria-label="Setup progress">
      {Array.from({ length: STEP_COUNT }, (_, i) => (
        <span
          key={i}
          className={`${dot} ${
            i === step ? 'bg-accent-agent opacity-100 scale-115' : 'bg-text-dim opacity-35 scale-90'
          }`}
        />
      ))}
    </div>
  );
}
