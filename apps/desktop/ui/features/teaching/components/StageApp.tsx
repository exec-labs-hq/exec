import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useReducedMotion } from 'framer-motion';
import { useEffect, useState } from 'react';

import { settledAt, type LessonView } from '../../../entities/explanation/model/scene.js';
import { ChevronLeftGlyph, ChevronRightGlyph, OpenRefGlyph } from '../../../components/icons/index.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { useStageActions } from '../runtime/useStageActions.js';
import { shownIndex, step, viewAt, type Review } from '../model/review.js';
import { useAnimationClock } from '../runtime/useAnimationClock.js';
import { useFollowUps } from '../runtime/useFollowUps.js';
import { useLessonView } from '../runtime/useLessonView.js';
import { BoardSurface } from './BoardSurface.js';
import { Caption } from './Caption.js';

const railButton =
  'flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) '
  + 'hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:pointer-events-none '
  + 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-agent';

const chip =
  'flex max-w-64 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-2.5 py-1.5 type-caption text-muted-foreground '
  + 'transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground outline-none '
  + 'disabled:opacity-30 disabled:pointer-events-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-agent';

/**
 * The Board: where a lesson that is not about the screen is drawn. It keeps the whole lesson, so a
 * step can be gone back to, and it never closes by itself: the Board is the lesson's picture.
 */
export function StageApp(): React.JSX.Element {
  const view = useLessonView();
  const followUps = useFollowUps(view.lessonId);
  const actions = useStageActions(view.lessonId);
  return <StageView view={view} followUps={followUps} onAsk={actions.ask} onOpenConsole={actions.openConsole} actions={actions} />;
}

export interface StageViewProps {
  view: LessonView;
  /** Questions the lesson suggests next. Picking one asks it in the chat. */
  followUps?: readonly string[];
  onAsk?: (question: string) => void;
  onOpenConsole?: () => void;
  actions?: ReturnType<typeof useStageActions>;
}

/** The Stage for a lesson it was given. Apart from `StageApp` so it can be shown without a window. */
export function StageView({ view, followUps = [], onAsk, onOpenConsole, actions }: StageViewProps): React.JSX.Element {
  const live = useAnimationClock(settledAt(view));
  const reducedMotion = useReducedMotion() ?? false;
  const [review, setReview] = useState<Review>(null);
  const shown = shownIndex(view, review);
  const count = Math.max(view.scenes.at(-1)?.total ?? 0, view.scenes.length);
  const first = view.scenes[0]?.index ?? 0;

  const go = (direction: -1 | 1): void => setReview((current) => step(view, current, direction));
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowLeft') go(-1);
      else if (event.key === 'ArrowRight') go(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const at = review === null || shown === null ? null : viewAt(view, shown);
  const drawn = at?.view ?? view;
  const now = at?.now ?? live;
  const saying = view.scenes.find((s) => s.index === shown)?.step.say ?? null;
  return (
    <div className="flex h-screen w-screen flex-col bg-background text-foreground">
      <header data-tauri-drag-region className="win-nav flex h-9 shrink-0 items-center pl-[80px] pr-3 select-none" />
      <main className="min-h-0 flex-1 px-3 pb-2 pt-0.5">
        <div className="board-paper-surface relative size-full overflow-hidden rounded-card border border-border shadow-panel">
          <BoardSurface view={drawn} now={now} surface="stage" reducedMotion={reducedMotion} />
          {actions?.error && <ErrorNotice
            {...actions.error}
            action={{ label: 'Try again', onClick: actions.retry }}
            onDismiss={actions.dismiss}
            className="absolute inset-x-3 bottom-3 z-10 shadow-floating"
          />}
        </div>
      </main>
      <footer className="flex shrink-0 flex-col gap-1.5 px-3 pb-2.5">
        <div title={saying ?? undefined} className="flex min-h-6 items-center justify-center px-2 [&>p]:line-clamp-2 [&>p]:text-muted-foreground">
          <Caption plain text={saying} />
        </div>
        <div className="flex w-full min-w-0 items-center gap-1.5 rounded-card border border-border bg-card p-1.5 shadow-panel">
          <nav className="flex shrink-0 items-center gap-0.5" aria-label="Lesson steps">
            <button type="button" className={railButton} aria-label="Previous step" disabled={shown === null || shown <= first} onClick={() => go(-1)}>
              <Icon icon={ChevronLeftGlyph} size="sm" />
            </button>
            <span className="min-w-10 text-center type-caption tabular-nums text-muted-foreground">
              {shown === null ? '0 / 0' : `${shown - first + 1} / ${count}`}
            </span>
            <button type="button" className={railButton} aria-label="Next step" disabled={review === null} onClick={() => go(1)}>
              <Icon icon={ChevronRightGlyph} size="sm" />
            </button>
          </nav>
          <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          {followUps.length === 0 || onAsk === undefined ? <div className="min-w-0 flex-1" /> : (
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto" role="group" aria-label="Ask next">
              {followUps.map((question) => (
                <button key={question} type="button" className={chip} title={question} aria-label={question} disabled={actions?.pending != null} aria-busy={actions?.pending === 'ask' || undefined} onClick={() => onAsk(question)}>
                  <span className="truncate">{question}</span>
                  <span aria-hidden="true" className="shrink-0 text-muted-foreground">
                    <Icon icon={ChevronRightGlyph} size="sm" />
                  </span>
                </button>
              ))}
            </div>
          )}
          <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          <Tooltip content="Open in Exec" hasHoverIndication={false}>
            <button
              type="button"
              aria-label="Open in Exec"
              aria-busy={actions?.pending === 'open' || undefined}
              disabled={actions?.pending != null}
              className={`${railButton} size-8 shrink-0 bg-muted text-foreground hover:bg-accent`}
              onClick={() => onOpenConsole?.()}
            >
              {actions?.pending === 'open'
                ? <LoadingIndicator label="Opening Exec" size="sm" visuallyHidden />
                : <Icon icon={OpenRefGlyph} size="sm" />}
            </button>
          </Tooltip>
        </div>
      </footer>
    </div>
  );
}
