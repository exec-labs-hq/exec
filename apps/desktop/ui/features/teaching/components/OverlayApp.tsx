import { useReducedMotion } from 'framer-motion';

import { captionAt, isFadedOut, settledAt, type LessonView } from '../../../entities/explanation/model/scene.js';
import { useAnimationClock } from '../runtime/useAnimationClock.js';
import { useLessonView } from '../runtime/useLessonView.js';
import { BoardSurface } from './BoardSurface.js';
import { Caption } from './Caption.js';

/**
 * A lesson drawn over the screen. The window is transparent and lets every click through, so this
 * only ever shows marks and a caption; it has nothing to click and nothing to focus.
 */
export function OverlayApp(): React.JSX.Element | null {
  return <OverlayView view={useLessonView()} />;
}

/** The overlay for a lesson it was given. Apart from `OverlayApp` so it can be shown without a window. */
export function OverlayView({ view }: { view: LessonView }): React.JSX.Element | null {
  const now = useAnimationClock(settledAt(view));
  const reducedMotion = useReducedMotion() ?? false;
  if (view.lessonId === null || isFadedOut(view, now)) return null;
  return (
    <div className="relative h-screen w-screen" aria-live="polite">
      <BoardSurface view={view} now={now} surface="overlay" reducedMotion={reducedMotion} />
      <div className="pointer-events-none absolute inset-x-0 bottom-28 flex justify-center px-6">
        <Caption text={captionAt(view, now)} />
      </div>
    </div>
  );
}
