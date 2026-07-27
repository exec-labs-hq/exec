/**
 * Transient captions above VoiceCluster. Long dictation shows only its newest
 * three lines plus elapsed time. In the focused console, stt:final animates a
 * visual clone toward the Turn Log insertion point; the overlay fades only.
 */
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useCoreEvent } from '../react/index.js';

interface Flight {
  text: string;
  left: number;
  top: number;
  width: number;
  x: number;
  y: number;
}

export interface CaptionBandProps {
  userText?: string;
  agentText?: string;
  interruptible?: boolean;
  hidden?: boolean;
  surface?: 'console' | 'overlay';
}

function clock(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  return `${mins}:${String(seconds % 60).padStart(2, '0')}`;
}

export function CaptionBand({
  userText = '',
  agentText = '',
  interruptible = false,
  hidden = false,
  surface = 'console',
}: CaptionBandProps): React.JSX.Element {
  const reducedMotion = useReducedMotion();
  const chipRef = useRef<HTMLParagraphElement>(null);
  const startedAt = useRef<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [shownAgent, setShownAgent] = useState(agentText);
  const [flight, setFlight] = useState<Flight | null>(null);
  const displayedUser = userText.length > 300 ? `…${userText.slice(-300)}` : userText;
  const transition = { duration: reducedMotion ? 0 : 0.18 };

  useEffect(() => {
    if (!userText) {
      startedAt.current = null;
      setElapsed(0);
      return undefined;
    }
    startedAt.current ??= Date.now();
    const update = () => setElapsed(Math.floor((Date.now() - (startedAt.current ?? Date.now())) / 1000));
    update();
    const timer = window.setInterval(update, 1_000);
    return () => window.clearInterval(timer);
  }, [userText.length > 0]);

  useEffect(() => {
    if (!agentText) {
      setShownAgent('');
      return undefined;
    }
    setShownAgent(agentText);
    const timer = window.setTimeout(() => setShownAgent(''), 4_000);
    return () => window.clearTimeout(timer);
  }, [agentText]);

  useCoreEvent('stt:final', ({ text }) => {
    if (surface !== 'console' || reducedMotion) return;
    window.setTimeout(() => {
      const source = chipRef.current?.getBoundingClientRect();
      const target = document.getElementById('turn-log-insertion-anchor')?.getBoundingClientRect();
      if (!source || !target) return;
      setFlight({
        text,
        left: source.left,
        top: source.top,
        width: source.width,
        x: target.right - source.right,
        y: target.top - source.top,
      });
      window.setTimeout(() => setFlight(null), 360);
    }, 32);
  });

  return (
    <div
      className={`pointer-events-none flex w-[min(620px,calc(100vw-28px))] flex-col items-center justify-end gap-2 overflow-hidden text-center transition-[opacity,min-height,margin] duration-(--duration-fast) ${hidden ? 'mb-0 h-0 min-h-0 opacity-0' : 'mb-4 h-auto min-h-[76px] opacity-100'}`}
      aria-live="polite"
      aria-atomic="false"
    >
      <AnimatePresence mode="popLayout">
        {shownAgent && (
          <motion.p
            key="agent-caption"
            initial={{ opacity: 0, y: reducedMotion ? 0 : 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={transition}
            className="m-0 line-clamp-2 max-w-[580px] text-[14px] leading-5 text-agent"
          >
            {shownAgent}
          </motion.p>
        )}
        {interruptible && shownAgent && (
          <motion.span key="interrupt" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="text-[10px] text-muted-foreground">
            tap to interrupt
          </motion.span>
        )}
        {userText && !flight && (
          <motion.p
            ref={chipRef}
            key="user-caption"
            initial={{ opacity: 0, y: reducedMotion ? 0 : 5, scale: reducedMotion ? 1 : 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: reducedMotion ? 0 : -7 }}
            transition={transition}
            className="relative m-0 line-clamp-3 max-w-[560px] overflow-hidden rounded-card border border-border-strong bg-card/90 px-4 py-1.5 text-center text-[13px] italic leading-5 text-foreground shadow-panel backdrop-blur-xl"
          >
            {displayedUser}
            {elapsed >= 15 && <span className="ml-2 whitespace-nowrap font-mono text-[10px] not-italic text-muted-foreground">{clock(elapsed)}</span>}
            <span className="pointer-events-none absolute inset-x-0 top-0 h-3 bg-gradient-to-b from-card/90 to-transparent" />
          </motion.p>
        )}
      </AnimatePresence>

      {flight && (
        <motion.div
          initial={{ x: 0, y: 0, opacity: 1, scale: 1 }}
          animate={{ x: flight.x, y: flight.y, opacity: 0, scale: 1.02 }}
          transition={{ duration: 0.32, ease: [0.3, 0.8, 0.3, 1] }}
          className="fixed z-[100] line-clamp-3 rounded-card border border-border-strong bg-card px-4 py-1.5 text-left text-[13px] leading-5 text-foreground shadow-panel"
          style={{ left: flight.left, top: flight.top, width: flight.width }}
          aria-hidden="true"
        >
          {flight.text}
        </motion.div>
      )}
    </div>
  );
}
