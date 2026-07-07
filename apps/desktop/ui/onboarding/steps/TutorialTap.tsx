/**
 * TutorialTap — wizard step 3 (report Flow A): the Mode 1 tap-toggle tutorial.
 * Renders: the ⌥Space instructions card, a live waveform proving the mic
 * works, and the "you did it" check once the user actually runs the ceremony.
 * How it fits: audio:level → WaveformView (imperative, bypasses React state);
 * state:changed → useAppStateWithPrev → ptt_capture→thinking edge → check.
 */
import { useEffect, useState } from 'react';
import { useAppStateWithPrev, WaveformView } from '../../shared/react/index.js';
import { CARD, KBD, STEP_TITLE, stepClass } from '../classnames';

/** Step 3 panel; `active` also gates the waveform's rAF loop — only the
 * visible step's meter may burn frames (60 fps fanless budget, report §10). */
export function TutorialTap({ active }: { active: boolean }): React.JSX.Element {
  const { current, prev } = useAppStateWithPrev();
  // Latched: once the ceremony succeeded the check never un-shows this mount.
  const [done, setDone] = useState(false);

  // Tutorial 1 succeeded when the user actually ran the ceremony: a capture
  // ended and the agent took over (ptt_capture → thinking). Observation only —
  // the transition itself is the core's. prev is ref-mirrored, so this edge is
  // seen exactly once per FSM transition; re-renders can never replay it.
  useEffect(() => {
    if (prev?.state === 'ptt_capture' && current?.state === 'thinking') setDone(true);
  }, [current, prev]);

  return (
    <section className={stepClass(active)} data-step="2">
      <h2 className={STEP_TITLE}>Try it</h2>
      <div className={CARD}>
        <p className="type-caption">
          tap <kbd className={KBD}>⌥Space</kbd> → speak → tap again
        </p>
        {/* Mounted from page load (hidden inside an inactive step is fine —
            bar sizing is pure CSS, height:100%); freeze/resume follows step
            visibility, exactly the old syncWaveform behavior. 220×44 box;
            ember = "you are being heard". */}
        <WaveformView
          id="tutorial-wave"
          className="h-11 w-55"
          colorVar="--accent-listen"
          active={active}
        />
        {/* "you did it" — invisible until the ceremony edge lands, then
            fades/scales in on --dur-wake (the old .check/.check--done pair;
            opacity+scale only, per the perf rules — Tailwind v4 scale-* sets the
            standalone `scale` property, so it must be named in the transition). */}
        <p
          id="tutorial1-check"
          className={
            'm-0 flex items-center gap-1.5 transition-[opacity,scale] ' +
            'duration-(--dur-wake) ease-wake ' +
            (done ? 'opacity-100 scale-100' : 'opacity-0 scale-85')
          }
        >
          <span className="text-success" aria-hidden="true">
            ✓
          </span>
          <span className="type-hint">you did it</span>
        </p>
      </div>
    </section>
  );
}
