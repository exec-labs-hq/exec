import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Square } from 'lucide-react';

import type { ViewElement } from '../model/resolve.js';
import { peekViewState, readViewState, writeViewState } from '../model/state-store.js';
import { encodeLessonKey } from '../runtime/lesson-voice.js';
import { useIntelligentUiHost } from '../runtime/host.js';
import { useLessonNarration } from '../runtime/useLessonNarration.js';
import { useBlock } from './block-context.js';
import { InCardContext } from './surface-context.js';
import { text, type Props } from './props.js';

export interface SceneView {
  element: ViewElement;
  body: ReactNode;
}

const NAV = 'inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40';
const TEXT_BUTTON = 'inline-flex h-6 items-center gap-1 rounded-sm px-2 text-[12px] text-muted-foreground interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * A lesson: scenes shown one at a time. When Exec is speaking the lesson, the scene follows the voice
 * and appears as its sentence is heard; otherwise, or once the person takes over with Back or Next,
 * they move through it at their own pace. Taking over also stops the voice, because the picture
 * would no longer match what is being said.
 */
export function Lesson({ id, props, scenes }: { id: string; props: Props; scenes: readonly SceneView[] }): React.JSX.Element {
  const { streaming, stateKey } = useBlock();
  const host = useIntelligentUiHost();
  const [simplifying, setSimplifying] = useState(false);
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(cooldownTimer.current), []);
  const sectionRef = useRef<HTMLElement>(null);
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<'prev' | 'next' | 'any' | null>(null);
  const sceneKey = `\0lesson:${id}`;
  const [entry, setEntry] = useState<{ key: string | null; index: number | null }>(() => {
    const saved = stateKey ? readViewState(stateKey)[sceneKey] : undefined;
    return { key: stateKey, index: typeof saved === 'number' ? saved : null };
  });
  const savedManual = stateKey ? peekViewState(stateKey)[sceneKey] : undefined;
  const manual = entry.key === stateKey ? entry.index : (typeof savedManual === 'number' ? savedManual : null);
  const finishedKey = JSON.stringify(
    scenes.filter((scene) => scene.element.closed || !streaming).map((scene) => text(scene.element.props.say)),
  );
  const finished = useMemo(() => JSON.parse(finishedKey) as string[], [finishedKey]);
  // Told apart from another lesson in the same block by where it sits in it.
  const narration = useLessonNarration(stateKey === null ? null : encodeLessonKey(stateKey, id), host.conversationId ?? null, finished, !streaming);

  const activeNarration = narration !== null && !narration.state.stopped;
  const waiting = activeNarration && manual === null && narration.state.current < 0;
  const speaking = activeNarration && narration.state.audible;
  const silentScene = activeNarration && manual === null && narration.state.current >= 0 && !narration.state.audible;
  const last = Math.max(scenes.length - 1, 0);
  const shown = Math.min(manual ?? Math.max(narration?.state.current ?? 0, 0), last);
  const scene = scenes[shown];
  const title = text(props.title);
  const sceneTitle = scene ? text(scene.element.props.title) : '';

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const nextBtn = nextRef.current && !nextRef.current.disabled ? nextRef.current : null;
    const prevBtn = prevRef.current && !prevRef.current.disabled ? prevRef.current : null;
    const chosen = target === 'next' ? nextBtn ?? prevBtn : target === 'prev' ? prevBtn ?? nextBtn : nextBtn ?? prevBtn;
    (chosen ?? sectionRef.current)?.focus();
  });
  const go = (index: number): void => {
    const clamped = Math.min(Math.max(index, 0), last);
    if (clamped <= 0 && document.activeElement === prevRef.current) pendingFocus.current = 'next';
    else if (clamped >= last && document.activeElement === nextRef.current) pendingFocus.current = 'prev';
    narration?.stop();
    setEntry({ key: stateKey, index: clamped });
    if (stateKey) writeViewState(stateKey, { ...peekViewState(stateKey), [sceneKey]: clamped });
  };
  const simplify = (): void => {
    if (!host.send || simplifying) return;
    const sceneRef = sceneTitle ? `scene ${shown + 1} ("${sceneTitle}")` : `scene ${shown + 1}`;
    const lessonRef = title ? `"${title}"` : 'this lesson';
    host.send(`Can you explain ${sceneRef} of ${lessonRef} more simply?`);
    setSimplifying(true);
    clearTimeout(cooldownTimer.current);
    cooldownTimer.current = setTimeout(() => setSimplifying(false), 1_500);
  };
  if (!scene || waiting) {
    return <p className="text-[12px] text-muted-foreground" role="status">{title ? `Getting ready: ${title}` : 'Getting the lesson ready'}</p>;
  }
  return (
    <section ref={sectionRef} tabIndex={-1} aria-label={title || 'Lesson'} className="flex min-w-0 flex-col gap-3 rounded-card border border-border bg-card p-3 outline-none">
      <header className="flex min-w-0 items-center justify-between gap-3">
        <h4 className="min-w-0 truncate text-[13px] font-semibold text-foreground">{title || 'Lesson'}</h4>
        <span className="shrink-0 text-[11.5px] tabular-nums text-muted-foreground" aria-live={speaking || streaming ? undefined : 'polite'} aria-atomic={speaking || streaming ? undefined : 'true'}>{shown + 1} of {streaming ? `${scenes.length}+` : scenes.length}</span>
      </header>
      {sceneTitle && <h5 className="text-[14px] font-semibold leading-snug text-foreground">{sceneTitle}</h5>}
      {silentScene && (
        <p className="text-[11.5px] text-muted-foreground" role="status">
          Narration is not playing - step through the scenes or mute your mic.
        </p>
      )}
      <InCardContext.Provider value><div className="flex min-w-0 flex-col gap-3">{scene.body}</div></InCardContext.Provider>
      <footer className="flex min-w-0 items-center gap-1">
        <button ref={prevRef} type="button" className={NAV} aria-label="Previous scene" disabled={shown === 0} onClick={() => go(shown - 1)}><ChevronLeft aria-hidden="true" className="size-4" /></button>
        <button ref={nextRef} type="button" className={NAV} aria-label="Next scene" disabled={shown >= last} onClick={() => go(shown + 1)}><ChevronRight aria-hidden="true" className="size-4" /></button>
        <span className="flex-1" />
        {speaking && <button type="button" className={TEXT_BUTTON} onClick={(event) => { if (document.activeElement === event.currentTarget) pendingFocus.current = 'any'; narration.stop(); }}><Square aria-hidden="true" className="size-3" />Stop voice</button>}
        {host.send && <button type="button" className={TEXT_BUTTON} disabled={simplifying} onClick={simplify}>Simplify</button>}
      </footer>
    </section>
  );
}
