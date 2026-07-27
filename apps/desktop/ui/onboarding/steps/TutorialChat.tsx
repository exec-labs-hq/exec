/**
 * TutorialChat — the live conversation panel shared by both tutorials.
 * Renders what the mic heard (right-aligned, periwinkle) and Exec's TEXT reply
 * (left-aligned, neutral) as chat bubbles, proving the round-trip worked. During
 * onboarding the agent replies in text only (voice muted, tools disabled — see
 * the core's practice mode), so this panel IS the feedback.
 * How it fits: stt:partial → the current turn's user text; agent:token (filtered
 * to the live session) → the current turn's Exec text; a fresh capture edge
 * (ptt_capture / listening) starts a new turn, so push-to-talk shows one
 * exchange and hands-free accumulates a back-and-forth. Only the ACTIVE step
 * accumulates, so each tutorial keeps its own clean transcript.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import { useAppState, useCoreEvent } from '../../shared/react/index.js';
import { BUBBLE_USER, BUBBLE_VOX, CONVO_HINT, CONVO_PANEL } from '../classnames';

/** One exchange: what you said + what Exec replied (either may still be filling). */
interface Turn {
  you: string;
  exec: string;
}

/** `active` gates accumulation so the hidden step never records into the shown
 * one. `hint` is the empty-state line before the first utterance. */
export function TutorialChat({ active, hint }: { active: boolean; hint: string }): React.JSX.Element {
  const current = useAppState();
  const [turns, setTurns] = useState<Turn[]>([]);

  // Refs so the event handlers (registered once) read live values without
  // resubscribing: which step is active, and the session tokens must match.
  const activeRef = useRef(active);
  activeRef.current = active;
  const sessionIdRef = useRef<string | null>(null);
  if (current?.session_id) sessionIdRef.current = current.session_id;

  // A reply is streaming → show the typing caret on the last Exec bubble.
  const streaming = current?.state === 'thinking' || current?.state === 'speaking';

  // Set the current turn's user text. Turns self-segment on the speech events
  // (no reliance on FSM edges, which map differently in hands-free): if the last
  // turn already has an Exec reply it's finished, so a fresh utterance opens a new
  // turn; otherwise we're still filling the current one. `final` overwrites the
  // last partial with the committed text.
  const setUserText = (text: string): void =>
    setTurns((t) => {
      const last = t[t.length - 1];
      if (!last || last.exec) return [...t, { you: text, exec: "" }];
      return [...t.slice(0, -1), { ...last, you: text }];
    });

  // Live STT hypotheses (rewrite as they refine).
  useCoreEvent('stt:partial', (pl) => {
    if (activeRef.current) setUserText(pl.text);
  });
  // Finalized utterance — always arrives (the bridge derives it from the
  // snapshot), so the user's bubble shows even when interim partials were skipped.
  useCoreEvent('stt:final', (pl) => {
    if (activeRef.current) setUserText(pl.text);
  });

  // Agent tokens append to the current turn's Exec text (session-filtered, Flow D).
  useCoreEvent('agent:token', (pl) => {
    if (!activeRef.current || pl.session_id !== sessionIdRef.current) return;
    setTurns((t) => {
      const last = t[t.length - 1];
      if (!last) return [{ you: "", exec: pl.text }];
      return [...t.slice(0, -1), { ...last, exec: last.exec + pl.text }];
    });
  });

  // Keep the newest line in view as text streams (scoped to the panel, not page).
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = panelRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, streaming]);

  const empty = turns.every((t) => !t.you && !t.exec);
  return (
    <div className={CONVO_PANEL} ref={panelRef} aria-live="polite">
      {empty ? (
        <p className={CONVO_HINT}>{hint}</p>
      ) : (
        turns.map((t, i) => {
          const last = i === turns.length - 1;
          return (
            <Fragment key={i}>
              {t.you && (
                <div className="flex justify-end">
                  <span className={BUBBLE_USER}>{t.you}</span>
                </div>
              )}
              {(t.exec || (last && streaming)) && (
                <div className="flex justify-start">
                  <span className={BUBBLE_VOX}>
                    {t.exec}
                    {last && streaming && <span className="ml-0.5 animate-pulse">▍</span>}
                  </span>
                </div>
              )}
            </Fragment>
          );
        })
      )}
    </div>
  );
}
