/**
 * ThinkingFace — S6 'thinking': three shimmer dots (pure CSS loop on #dots)
 * plus an elapsed-seconds stopwatch so a long tool-less think never looks
 * hung. The waveform is gone here by design — this face simply doesn't render
 * one (unmounting the capture face froze it for free).
 * How it fits: <Pill/> mounts it on 'thinking' → local 500ms interval ticks
 * the label; unmount clears the interval — the stopwatch is view-only and
 * restarts from 0s per think, exactly like the old pill.ts timer.
 */
import { useEffect, useState, type JSX } from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type { SessionState } from '../../shared/events.js';
import { Actions } from './Actions';

/** S6: dots + "Ns" stopwatch; 500ms tick keeps the label honest without churn. */
export function ThinkingFace({
  state,
  sessionId,
}: {
  state: SessionState;
  sessionId: string | null;
}): JSX.Element {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(() => {
      setSecs(Math.floor((Date.now() - start) / 1000));
    }, 500);
    return () => window.clearInterval(timer); // unmount = think ended; never leak the tick
  }, []);

  // Dot looks are utilities; the shimmer loop + per-dot delays stay in
  // overlay.css (#dots i keyframes) — animation compositions don't port well.
  const dot = 'size-1.5 rounded-full bg-accent-agent opacity-25';
  return (
    <VStack gap={2} justify="center" className="pill-face">
      <HStack gap={3} align="center" className="pill-main-row">
      <span id="dots" aria-hidden="true" className="inline-flex items-center gap-1">
        <i className={dot} />
        <i className={dot} />
        <i className={dot} />
      </span>
      <Heading level={3} maxLines={1} className="pill-primary">Thinking</Heading>
      <Text id="elapsed" type="supporting" color="secondary" hasTabularNumbers className="pill-timer">
        {secs}s
      </Text>
      <Actions state={state} sessionId={sessionId} />
      </HStack>
    </VStack>
  );
}
