/**
 * ConversationFace — the duplex faces: S4/S5 'handsfree_locked' (last user
 * turn + streaming agent caption + barge-in hint) and 'speaking' (S5-lite:
 * periwinkle waveform + caption only; transcript/hint get `hidden` there).
 * Why: both faces share one continuously-mounted waveform whose tint follows
 * the floor (ember = user, periwinkle = agent) — <Pill/> owns the floor (the
 * glow needs it too) and passes it down; this face owns the tts:flushed
 * bar-collapse choreography. The caption/transcript TEXT also lives in Pill:
 * the core streams every agent:token during 'thinking' (before 'speaking' is
 * ever broadcast) and each turn's face swap unmounts this component, so
 * text accumulated here would be lost before this face could show it.
 * How it fits: <Pill floor/> → waveform tint; Pill's agent:token store →
 * `caption` prop → #caption; Pill's stt store → `transcript` prop →
 * LiveTranscript leaf; tts:flushed → freeze 1 frame → 120ms scaleY-collapse
 * class on the waveform box → resume on mic.
 */
import { useEffect, useRef, useState, type JSX } from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type { SessionState } from '../../shared/events.js';
import { useCoreEvent, WaveformView } from '../../shared/react/index.js';
import type { Floor } from '../Pill';
import { Actions } from './Actions';
import { LiveTranscript, WAVE_CLASS } from './ListeningFace';

/** S4/S5 + speaking: floor-tinted waveform, transcript, caption, barge-in hint. */
export function ConversationFace({
  state,
  sessionId,
  floor,
  transcript,
  caption,
}: {
  state: SessionState;
  sessionId: string | null;
  floor: Floor;
  /** Last user turn (Pill's stt:partial/final store — survives face swaps). */
  transcript: string;
  /** Streaming agent reply (Pill's agent:token store — accumulated across
   * thinking → speaking, reset at the next capture's entry edge up in Pill). */
  caption: string;
}): JSX.Element {
  // Barge-in row (§10): agent's voice visibly dies — freeze one frame,
  // collapse the bars 120ms (#wave.collapse), then ember returns (Pill flips
  // the floor on the same 120ms clock) and the bars ride the mic again.
  const [collapsing, setCollapsing] = useState(false);
  const collapseTimer = useRef(0);
  useCoreEvent('tts:flushed', () => {
    setCollapsing(true);
    window.clearTimeout(collapseTimer.current);
    collapseTimer.current = window.setTimeout(() => setCollapsing(false), 120);
  });
  // Face swapped away mid-collapse: drop the timer, never set state after death.
  useEffect(() => () => window.clearTimeout(collapseTimer.current), []);

  const locked = state === 'handsfree_locked';
  return (
    <VStack gap={2} justify="center" className="pill-face">
      <HStack gap={3} align="center" className="pill-main-row">
        <WaveformView
          id="wave"
          // barge-in: scaleY 0.06 — the agent's voice visibly dies (§10);
          // WAVE_CLASS carries the 120ms transform transition it rides
          className={WAVE_CLASS + (collapsing ? ' scale-y-[0.06]' : '')}
          colorVar={floor === 'listen' ? '--accent-listen' : '--accent-agent'}
          active={!collapsing}
        />
        <Heading level={3} maxLines={1} className="pill-primary">
          {caption.trim() || (locked ? 'Hands-free is live' : 'Speaking')}
        </Heading>
        <Actions state={state} sessionId={sessionId} />
      </HStack>
      {/* transcript + hint belong to the locked duplex face only; plain
          'speaking' (S5-lite) shows just waveform + caption — old data-state gate */}
      <LiveTranscript text={transcript} shown={locked} />
      <Text id="caption" type="body" color="secondary" maxLines={2} className="pill-caption">
        {caption}
      </Text>
      {/* ember ● = the mic is live. Concatenation, not a template literal:
          Tailwind's scanner drops a class glued to `${`. */}
      <Text id="hint" type="supporting" color="accent" maxLines={1} className={'pill-hint' + (locked ? '' : ' hidden')}>
        mic live · just start talking to interrupt
      </Text>
    </VStack>
  );
}
