import { useEffect, useState } from 'react';
import { companionDragFeedback, onCompanionDragFeedback, type CompanionDragFeedback } from '../../../platform/tauri/companion.js';

/** Native tracking owns completion: a drag can consume pointerup before the page sees it. */
export function useCompanionDrag(): boolean {
  const [feedback, setFeedback] = useState<CompanionDragFeedback>({ revision: -1, dragging: false });
  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    const receive = (next: CompanionDragFeedback): void => {
      if (active) setFeedback((current) => next.revision > current.revision ? next : current);
    };
    void (async () => {
      const unlisten = await onCompanionDragFeedback(receive);
      if (!active) { unlisten(); return; }
      stop = unlisten;
      receive(await companionDragFeedback());
    })().catch(() => undefined);
    return () => { active = false; stop?.(); };
  }, []);
  return feedback.dragging;
}
