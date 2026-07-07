/**
 * TutorialHold — wizard step 4 (report Flow A): the Mode 2 hands-free tutorial.
 * Renders: the hold-past-the-thunk instructions card, the lock ring that
 * lights while handsfree_locked is truly engaged, and the "Finish setup"
 * button that ends onboarding.
 * How it fits: state:changed → useAppState → lock-ring--locked class
 * (onboarding.css cross-fades the rings); done → openHub('live') then
 * hideCurrentWindow() — the core only closes the wizard on its native ✕
 * (main.rs CloseRequested), so ending the flow in-page must self-dismiss.
 */
import { hideCurrentWindow, openHub } from '../../shared/ipc.js';
import { useAppState } from '../../shared/react/index.js';
import { BTN_PRIMARY, CARD, KBD, STEP_TITLE, stepClass } from '../classnames';

/** Step 4 panel; the ring mirrors the FSM — it lights exactly while
 * hands-free is engaged, so the user sees the lock take and release. */
export function TutorialHold({ active }: { active: boolean }): React.JSX.Element {
  const state = useAppState();
  const locked = state?.state === 'handsfree_locked';

  return (
    <section className={stepClass(active)} data-step="3">
      <h2 className={STEP_TITLE}>Go hands-free</h2>
      <div className={CARD}>
        <p className="type-caption">
          hold <kbd className={KBD}>⌥Space</kbd> past the{' '}
          <em className="italic text-accent-agent">thunk</em> — Vox locks in and keeps listening
          until you tap again
        </p>
        <div
          id="lock-ring"
          className={locked ? 'lock-ring lock-ring--locked' : 'lock-ring'}
          aria-hidden="true"
        />
        {/* TODO(onboarding-complete): the core should persist a "first run
            finished" flag when this fires (core-side session store); the view
            can only navigate. */}
        <button
          id="done"
          className={`${BTN_PRIMARY} type-button`}
          onClick={() => {
            // Hub first (zero-gap rule: some window is always visible), then
            // dismiss this wizard — nothing else ever hides it (the core only
            // does so for the native ✕).
            void openHub('live');
            void hideCurrentWindow();
          }}
        >
          Finish setup
        </button>
      </div>
    </section>
  );
}
