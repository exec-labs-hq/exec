import type { ReactNode } from 'react';

import { LessonSteps, type LessonStepsProps } from './LessonSteps.js';

export interface LessonFrameProps {
  title: string | null;
  /** The Board: paper with the lesson drawn on it, and anything laid over it. */
  board: ReactNode;
  /** The sentence for the step shown, in full. */
  saying: string | null;
  steps: LessonStepsProps;
}

/**
 * How a saved lesson is shown in its tab: the title, the Board, the sentence said with the step on
 * screen, and the steps.
 */
export function LessonFrame({ title, board, saying, steps }: LessonFrameProps): React.JSX.Element {
  return (
    <div className="flex size-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-10 shrink-0 select-none items-center px-4">
        <h1 className="min-w-0 flex-1 truncate type-caption font-medium text-foreground" title={title ?? undefined}>
          {title ?? ''}
        </h1>
      </header>
      <main className="min-h-0 flex-1 px-3">
        <div className="board-paper-surface relative size-full overflow-hidden rounded-card border border-border shadow-panel">
          {board}
        </div>
      </main>
      <footer className="flex shrink-0 flex-col items-center gap-2 px-4 pb-3 pt-3">
        {/* Room for two lines always, so the steps below do not jump as sentences change length. */}
        <div className="flex min-h-10 w-full max-w-2xl items-center justify-center">
          {saying === null ? null : (
            <p role="status" className="line-clamp-3 text-center text-sm leading-relaxed text-foreground" title={saying}>
              {saying}
            </p>
          )}
        </div>
        <LessonSteps {...steps} />
      </footer>
    </div>
  );
}
