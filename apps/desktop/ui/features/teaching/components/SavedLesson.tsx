import { useReducedMotion } from 'framer-motion';
import { useEffect, useState } from 'react';

import type { BoardStep } from '../../../entities/explanation/model/board.js';
import { settledAt } from '../../../entities/explanation/model/scene.js';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { parseSavedLesson, savedLessonAt } from '../model/saved-lesson.js';
import { useAnimationClock } from '../runtime/useAnimationClock.js';
import { BoardSurface } from './BoardSurface.js';
import { LessonFrame } from './LessonFrame.js';

export interface SavedLessonProps {
  /** Stable for this lesson, so its marks draw the same way every time. */
  lessonId: string;
  title: string;
  /** Reads the lesson's `board.json`. */
  load: () => Promise<string>;
}

type Loaded = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; steps: readonly BoardStep[] };

/**
 * A lesson opened again from a chat's results. It starts at the first step and draws each step as it
 * is reached, with its sentence underneath; the arrow keys step through it while it has focus.
 */
export function SavedLesson({ lessonId, title, load }: SavedLessonProps): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [position, setPosition] = useState({ index: 0, at: Date.now() });
  useEffect(() => {
    let current = true;
    setLoaded({ status: 'loading' });
    load().then(
      (text) => {
        if (!current) return;
        const steps = parseSavedLesson(text);
        setLoaded(steps === null ? { status: 'failed' } : { status: 'ready', steps });
        setPosition({ index: 0, at: Date.now() });
      },
      () => { if (current) setLoaded({ status: 'failed' }); },
    );
    return () => { current = false; };
  }, [load, attempt]);

  const steps = loaded.status === 'ready' ? loaded.steps : [];
  const view = savedLessonAt(lessonId, title, steps, position.index, position.at);
  const now = useAnimationClock(settledAt(view));
  const reducedMotion = useReducedMotion() ?? false;

  if (loaded.status === 'loading') {
    return <div className="flex size-full items-center justify-center"><LoadingIndicator label={`Loading ${title}`} labelClassName="type-caption text-muted-foreground" /></div>;
  }
  if (loaded.status === 'failed') {
    return (
      <div className="flex size-full items-center justify-center p-6">
        <EmptyStateCard
          title="This lesson could not be shown."
          description="Try loading it again."
          action={<button type="button" onClick={() => setAttempt((n) => n + 1)} className="inline-flex h-7 items-center rounded-sm border border-border px-3 type-button text-foreground interactive-surface">Try again</button>}
        />
      </div>
    );
  }
  const show = (index: number): void => setPosition({ index: Math.min(steps.length - 1, Math.max(0, index)), at: Date.now() });
  return (
    <div
      className="size-full outline-none"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') show(position.index - 1);
        else if (event.key === 'ArrowRight') show(position.index + 1);
      }}
    >
      <LessonFrame
        title={title}
        saying={steps[position.index]?.say ?? null}
        board={<BoardSurface view={view} now={now} surface="board" reducedMotion={reducedMotion} />}
        steps={{
          shown: position.index,
          count: steps.length,
          canBack: position.index > 0,
          canForward: position.index < steps.length - 1,
          onBack: () => show(position.index - 1),
          onForward: () => show(position.index + 1),
          onJump: show,
        }}
      />
    </div>
  );
}
