import { useEffect, useRef, useState } from 'react';

import { teachAsk, teachOpenConsole } from '../../../platform/tauri/teach.js';

type Action = { kind: 'open' } | { kind: 'ask'; question: string };
interface Owner { lessonId: string | null; active: boolean; flight: symbol | null }
interface Feedback { owner: Owner; pending: Action | null; failed: Action | null }

/** One action at a time, owned by the exact mounted lesson rather than the floating window. */
export function useStageActions(lessonId: string | null) {
  const owner = useRef<Owner>({ lessonId, active: true, flight: null });
  if (owner.current.lessonId !== lessonId) {
    owner.current.active = false;
    owner.current = { lessonId, active: true, flight: null };
  }
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  useEffect(() => {
    owner.current.active = true;
    return () => { owner.current.active = false; };
  }, []);
  const renderedOwner = owner.current;
  const visible = feedback?.owner === renderedOwner ? feedback : null;
  const run = async (action: Action): Promise<void> => {
    const captured = renderedOwner;
    if (owner.current !== captured || !captured.active || captured.flight !== null) return;
    const flight = Symbol('stage-action');
    captured.flight = flight;
    const current = (): boolean => captured.active && owner.current === captured && captured.flight === flight;
    setFeedback({ owner: captured, pending: action, failed: null });
    try {
      if (action.kind === 'open') await teachOpenConsole();
      else await teachAsk(action.question);
    } catch {
      if (current()) setFeedback({ owner: captured, pending: null, failed: action });
    } finally {
      if (current()) {
        captured.flight = null;
        setFeedback(previous => previous?.owner === captured ? { ...previous, pending: null } : previous);
      }
    }
  };
  const failed = visible?.failed;
  return {
    pending: visible?.pending?.kind ?? null,
    error: failed ? {
      title: failed.kind === 'open' ? "Couldn't open Exec" : "Couldn't ask that question",
      description: failed.kind === 'open' ? 'Your lesson is still here. Try again.' : 'Try asking the question again.',
    } : null,
    ask: (question: string): void => { void run({ kind: 'ask', question }); },
    openConsole: (): void => { void run({ kind: 'open' }); },
    retry: (): void => { if (failed) void run(failed); },
    dismiss: (): void => { if (owner.current === renderedOwner && renderedOwner.active) setFeedback(null); },
  };
}
