/**
 * Wizard — the onboarding window's 4-step machine (report Flow A):
 * welcome → permission ladder → push-to-talk (live) → hands-free (live).
 * Why: the product is invisible by design; without this walkthrough a new user
 * never grants the permissions that make it work, nor learns the two voice-key
 * gestures. The last two steps are hands-on: you can't advance past them by
 * clicking — you advance by actually performing the gesture, so the muscle
 * memory is learned here, live, before the wizard closes.
 * How it fits: this owns the gate state (perms snapshot + which gesture has
 * been performed) and the nav's Next/Finish enablement; step panels report
 * their live gesture success up via onComplete. The step machine is pure VIEW
 * state - the FSM stays in Rust. done -> completeOnboarding -> openExecConsole('home').
 */
import { useCallback, useState } from 'react';
import { completeOnboarding, hideCurrentWindow, openExecConsole } from '../shared/ipc.js';
import { PERMS_BYPASS } from '../shared/devFlags.js';
import { usePerms } from '../shared/react/index.js';
import { BTN, BTN_PRIMARY } from './classnames';
import { AuthHero } from './steps/AuthHero';
import { PermissionLadder } from './steps/PermissionLadder';
import { TutorialTap } from './steps/TutorialTap';
import { TutorialHold } from './steps/TutorialHold';

const STEP_COUNT = 4;

/** localStorage key — report Flow A: progress is saved if you quit mid-setup. */
const STEP_KEY = 'exec.onboarding.step';

/** Restore the saved step, rejecting anything outside 0..STEP_COUNT-1 so a
 * corrupted value can never strand the wizard on a panel that doesn't exist. */
function readSavedStep(): number {
  const raw = Number(localStorage.getItem(STEP_KEY));
  return Number.isInteger(raw) && raw >= 0 && raw < STEP_COUNT ? raw : 0;
}

/**
 * The whole wizard: four always-mounted step panels + the prev/dots/next nav.
 * All four stay mounted (stepClass hides inactive ones with `hidden`) so
 * in-progress view state — a granted-permission row, a latched "you did it" —
 * survives Back/Next.
 */
export function Wizard(): React.JSX.Element {
  const [step, setStep] = useState(readSavedStep);
  // Gate state. Perms drives step 2's Next; the two "did the gesture live"
  // latches drive step 3's auto-advance and step 4's Finish. Latched, never
  // reset: a user who did the gesture then stepped Back has still learned it.
  const perms = usePerms();
  const [authDone, setAuthDone] = useState(false);
  const [pttDone, setPttDone] = useState(false);
  const [handsfreeDone, setHandsfreeDone] = useState(false);

  /** Move the wizard; clamping means stray clicks can never strand the view. */
  const goTo = useCallback((next: number): void => {
    const clamped = Math.min(Math.max(next, 0), STEP_COUNT - 1);
    localStorage.setItem(STEP_KEY, String(clamped)); // progress survives quit
    setStep(clamped);
  }, []);

  const onAuthComplete = useCallback(() => {
    setAuthDone(true);
    goTo(1); // "Continue to exec" advances the wizard — no second click needed
  }, [goTo]);
  const onPttComplete = useCallback(() => setPttDone(true), []);
  const onHandsfreeComplete = useCallback(() => setHandsfreeDone(true), []);

  // No auto-advance: performing the gesture only ENABLES Next (gates below), so
  // the user can read Exec's text reply and try again before moving on.

  // End the flow from inside the page: the core only hides the wizard on its
  // native ✕, so finishing must open the console first (zero-gap rule: some window
  // is always visible), then self-dismiss.
  const finish = useCallback(() => {
    void (async () => {
      await completeOnboarding();
      await openExecConsole('home');
      await hideCurrentWindow();
    })();
  }, []);

  // All three grants are required (matches PermissionLadder). Accessibility +
  // Screen are observable and gate hard; the voice-key tap can't even fire
  // without Accessibility. Mic may be unobservable (null), so only an explicit
  // denial blocks it — its real prompt fires when execd first captures.
  // PERMS_BYPASS unlocks Next without real grants under Vite dev, since an
  // unsigned debug binary can't reliably hold TCC grants.
  const permsReady =
    PERMS_BYPASS ||
    (perms?.accessibility === true && perms.screen === true && perms.mic !== false);
  const lastStep = step === STEP_COUNT - 1;
  // Whether the nav's forward button is currently allowed. Steps 3/4 advance by
  // gesture, so their forward affordance stays locked until the latch flips.
  const canAdvance =
    step === 0 ? authDone : step === 1 ? permsReady : step === 2 ? pttDone : handsfreeDone;

  return (
    /* Wizard frame: fills the window (size comes from Rust) — a centered stage
       that every step shares, with the nav row pinned at the bottom. */
    <main className="flex h-full flex-col px-11 pt-10 pb-6">
      <AuthHero active={step === 0} complete={authDone} onComplete={onAuthComplete} />
      <PermissionLadder active={step === 1} perms={perms} />
      <TutorialTap active={step === 2} onComplete={onPttComplete} />
      <TutorialHold active={step === 3} onComplete={onHandsfreeComplete} />

      {/* Back · dots · forward. The forward slot is "Next" until the last step,
          where it becomes the accent "Finish setup". Both stay in the SAME slot
          so the row never re-flows between steps. */}
      <nav className="flex items-center justify-between pt-5">
        <button className={`${BTN} type-button`} disabled={step === 0} onClick={() => goTo(step - 1)}>
          Back
        </button>
        <Dots step={step} />
        {lastStep ? (
          <button className={`${BTN_PRIMARY} type-button`} disabled={!canAdvance} onClick={finish}>
            Finish setup
          </button>
        ) : (
          <button className={`${BTN} type-button`} disabled={!canAdvance} onClick={() => goTo(step + 1)}>
            Next
          </button>
        )}
      </nav>
    </main>
  );
}

/** Progress dots keyed off the current step; count lives beside STEP_COUNT so
 * the row can never drift from the number of panels. */
function Dots({ step }: { step: number }): React.JSX.Element {
  // 7px dots; the active one brightens to agent periwinkle and grows slightly,
  // riding --duration-fast so the hop honors reduced-motion. transition-[opacity,scale]:
  // Tailwind v4 scale-* sets the standalone `scale` property, so it must be
  // named here or the grow/shrink snaps while only opacity animates.
  const dot = 'size-[7px] rounded-full transition-[opacity,scale] duration-(--duration-fast) ease-standard';
  return (
    <div className="flex gap-2" aria-label="Setup progress">
      {Array.from({ length: STEP_COUNT }, (_, i) => (
        <span
          key={i}
          className={`${dot} ${
            i === step ? 'bg-agent opacity-100 scale-115' : 'bg-text-dim opacity-35 scale-90'
          }`}
        />
      ))}
    </div>
  );
}
