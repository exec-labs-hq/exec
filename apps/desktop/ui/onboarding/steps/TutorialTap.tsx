/**
 * TutorialTap — wizard step 3 (report Flow A): the push-to-talk tutorial.
 * Renders: the right-Option keycap (lights periwinkle the instant it's pressed),
 * a compact live waveform, and the conversation panel — your words transcribed
 * and Exec's TEXT reply — so the round-trip is visibly proven. The reply is
 * text-only (voice muted, no actions) via the core's practice mode.
 * How it fits: voicekeys:changed → useVoiceKeys → the keycap; audio:level →
 * WaveformView (the pill's 16-bar meter); stt:partial + agent:token →
 * TutorialChat; state:changed → the ptt_capture→thinking success edge → onComplete.
 */
import { useEffect, useState } from 'react';
import { useAppStateWithPrev, useVoiceKeys, WaveformView } from '../../shared/react/index.js';
import { CARD, STEP_LEAD, STEP_TITLE, stepClass } from '../classnames';
import { KeyCue, PTT_COMBO } from './KeyCue';
import { TutorialChat } from './TutorialChat';

/** Step 3 panel; `active` gates the waveform's rAF loop and the chat's
 * accumulation — only the visible step burns frames / records. `onComplete`
 * fires once, the first time the gesture succeeds. */
export function TutorialTap({
  active,
  onComplete,
}: {
  active: boolean;
  onComplete: () => void;
}): React.JSX.Element {
  const { current, prev } = useAppStateWithPrev();
  const held = useVoiceKeys();
  const [done, setDone] = useState(false);
  const capturing = current?.state === 'ptt_capture';

  // Success = the user ran the ceremony: capture ended and the turn began
  // (ptt_capture → thinking). Observation only; `done` guards a single fire.
  // The reply is text-only (practice mode), so no voice/actions accompany it.
  useEffect(() => {
    if (!done && prev?.state === 'ptt_capture' && current?.state === 'thinking') {
      setDone(true);
      onComplete();
    }
  }, [current, prev, done, onComplete]);

  return (
    <section className={stepClass(active)} data-step="2">
      <h2 className={STEP_TITLE}>Try it — push to talk</h2>
      <p className={STEP_LEAD}>Hold the key, say something out loud, then let go.</p>
      <div className={CARD}>
        <KeyCue combo={PTT_COMBO} held={held} />
        {/* Compact 16-bar meter (the pill's WaveformView), fed by the same live
            audio:level stream; centered so the bar cluster reads tight. */}
        <WaveformView
          id="tutorial-wave"
          className="h-6 w-full justify-center"
          colorVar="--listen"
          active={active}
        />
        <TutorialChat active={active} hint="Say something, your words and Exec's reply show up here." />
        {/* Quiet prompt; hides once the gesture has been performed. */}
        {!done && (
          <p className="m-0 type-caption text-muted-foreground">
            {capturing ? 'Listening… say something, then release' : 'Hold right option to talk'}
          </p>
        )}
      </div>
    </section>
  );
}
