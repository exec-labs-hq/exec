/**
 * TutorialHold — wizard step 4 (report Flow A): the Mode 2 hands-free tutorial.
 * Renders: the right-Option + right-Command keycaps (light one-by-one as you
 * build the chord, then BOTH stay lit while hands-free is locked — until Escape,
 * since the lock, not your fingers, holds the floor), the primary waveform, and
 * the conversation panel for a bidirectional TEXT back-and-forth (voice muted,
 * no actions via practice mode). Reaching handsfree_locked calls onComplete.
 * How it fits: voicekeys:changed → useVoiceKeys → the keycaps; state:changed →
 * useAppStateWithPrev → locked → onComplete; audio:level → WaveformView; stt:partial +
 * agent:token → TutorialChat. completeOnboarding ends the session on Finish.
 */
import { useEffect, useState } from 'react';
import { useAppStateWithPrev, useVoiceKeys, WaveformView } from '../../shared/react/index.js';
import { CARD, KBD, STEP_LEAD, STEP_TITLE, stepClass } from '../classnames';
import { HANDSFREE_COMBO, KeyCue } from './KeyCue';
import { TutorialChat } from './TutorialChat';

/** Step 4 panel; the waveform mirrors live mic energy. `onComplete` fires
 * once, the first time the lock engages. */
export function TutorialHold({
  active,
  onComplete,
}: {
  active: boolean;
  onComplete: () => void;
}): React.JSX.Element {
  const { current } = useAppStateWithPrev();
  const held = useVoiceKeys();
  const locked = current?.state === 'handsfree_locked';
  const [done, setDone] = useState(false);

  // The chord is a momentary press that TOGGLES a lock (not a hold), so raw
  // key state clears the instant you let go. While hands-free is engaged, keep
  // BOTH caps lit — the lock, not your fingers, is what's "held". Before the
  // lock they reflect the live press so you see the one-by-one build-up; Escape
  // ends the lock and both caps go dark.
  const capsHeld = locked ? { right_option: true, right_command: true } : held;

  // Latch success when the lock engages. The lock stays visibly engaged so the
  // user can converse; completeOnboarding ends the session (Rust end_session →
  // interrupt + lock_stop) when they click Finish. Practice mode keeps the whole
  // exchange text-only — no voice, no actions.
  useEffect(() => {
    if (locked && !done) {
      setDone(true);
      onComplete();
    }
  }, [locked, done, onComplete]);

  return (
    <section className={stepClass(active)} data-step="3">
      <h2 className={STEP_TITLE}>Go hands-free</h2>
      <p className={STEP_LEAD}>
        Add right Command to lock Exec on, it keeps listening until you press{' '}
        <kbd className={KBD}>Escape</kbd>
      </p>
      <div className={CARD}>
        <KeyCue combo={HANDSFREE_COMBO} held={capsHeld} />
        <WaveformView
          id="tutorial-hold-wave"
          className="h-6 w-full justify-center"
          colorVar="--agent"
          active={active}
        />
        <TutorialChat active={active} hint="Talk naturally, the back-and-forth appears here." />
        {!done && (
          <p className="m-0 type-hint text-muted-foreground">
            Hold right Option + right Command to lock in
          </p>
        )}
      </div>
    </section>
  );
}
