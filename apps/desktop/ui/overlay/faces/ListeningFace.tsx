/**
 * ListeningFace — the capture faces: S2 'listening' (waveform only, mode
 * still undecided) and S3 'ptt_capture' (ember waveform + "Listening…" label
 * + live transcript). #label/#transcript are hidden while state='listening'
 * (state-conditional classes), so one component covers both without branching
 * DOM — the port of the old overlay.css data-state visibility matrix.
 * How it fits: <Pill/> mounts it while capturing → WaveformView rides
 * audio:level imperatively; the transcript TEXT comes down from Pill's
 * stt:partial/final store (faces swap per state, so text held here would die
 * with the mount — the committed "last user turn" must outlive the face).
 */
import type { JSX } from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type { SessionState } from '../../shared/events.js';
import { Actions } from './Actions';

/** The pill's waveform box: 22×96px; the transform transition is what the
 * barge-in scaleY collapse rides (ConversationFace toggles the scale class).
 * One string used by both mounting faces so the meter never changes shape. */
export const WAVE_CLASS = 'pill-wave origin-center transition-transform duration-[120ms] ease-resize';

/**
 * Live transcript line — render-only. Pill's store feeds it: stt:partial
 * rewrites it live (the sidecar emits no stt:final); the text survives face
 * swaps because Pill (which never unmounts) owns it. Shared with
 * ConversationFace, where it stands in as the "last user turn" line.
 */
export function LiveTranscript({
  text,
  shown,
}: {
  text: string;
  /** false keeps the node mounted but invisible (S2 listening / S5 speaking
   * hide the line) — port of the old `#pill[data-state] #transcript` gate. */
  shown: boolean;
}): JSX.Element {
  return (
    // min-h keeps the pill from jittering between partials. Concatenation, not
    // a template literal: Tailwind's scanner drops a class glued to `${`.
    <Text id="transcript" type="code" color="secondary" maxLines={1} className={'pill-secondary' + (shown ? '' : ' hidden')}>
      {text}
    </Text>
  );
}

/** S2/S3: ember waveform, label + transcript (state-gated), hover-reveal ⤢/✕. */
export function ListeningFace({
  state,
  sessionId,
  transcript,
}: {
  state: SessionState;
  sessionId: string | null;
  /** Live/committed user speech from Pill's stt store. */
  transcript: string;
}): JSX.Element {
  const capturing = state === 'ptt_capture';
  const prompt = transcript.trim() || (capturing ? 'Listening to your screen' : 'Ask anything about your screen');
  return (
    <VStack gap={2} justify="center" className="pill-face">
      <HStack gap={3} align="center" className="pill-main-row">
        <StatusDot variant="accent" label="Listening" isPulsing className="pill-status-dot pill-status-dot--listen" />
        <Heading id="label" level={3} maxLines={1} className="pill-primary">
          {prompt}
        </Heading>
        <Actions state={state} sessionId={sessionId} />
      </HStack>
      <LiveTranscript text="Listening" shown={false} />
    </VStack>
  );
}
