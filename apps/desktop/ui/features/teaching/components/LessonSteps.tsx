import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';

const stepButton =
  'flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) '
  + 'hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:pointer-events-none '
  + 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-agent';

export interface LessonStepsProps {
  /** Position of the step shown, from 0, or `null` before the first step. */
  shown: number | null;
  /** Steps known so far. */
  count: number;
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onJump: (position: number) => void;
}

/**
 * Where the lesson is: back and forward, and one short bar per step that can be clicked to go there.
 * Steps already seen are solid, the one shown is the brand color, and the rest are faint.
 */
export function LessonSteps({ shown, count, canBack, canForward, onBack, onForward, onJump }: LessonStepsProps): React.JSX.Element {
  return (
    <nav className="flex min-w-0 items-center gap-2" aria-label="Lesson steps">
      <button type="button" className={stepButton} aria-label="Previous step" disabled={!canBack} onClick={onBack}>
        <Icon icon={ChevronLeftGlyph} size="sm" />
      </button>
      <ol className="flex min-w-0 items-center gap-1">
        {Array.from({ length: count }, (_, position) => (
          <li key={position} className="flex">
            <button
              type="button"
              aria-label={`Step ${position + 1}`}
              aria-current={position === shown ? 'step' : undefined}
              onClick={() => onJump(position)}
              className="group flex h-5 items-center outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-agent"
            >
              <span
                className={`h-1 rounded-pill transition-all duration-(--duration-fast) motion-reduce:transition-none ${
                  position === shown ? 'w-6 bg-agent' : shown !== null && position < shown ? 'w-3 bg-foreground/60' : 'w-3 bg-border group-hover:bg-muted-foreground'
                }`}
              />
            </button>
          </li>
        ))}
      </ol>
      <button type="button" className={stepButton} aria-label="Next step" disabled={!canForward} onClick={onForward}>
        <Icon icon={ChevronRightGlyph} size="sm" />
      </button>
      <span className="type-caption tabular-nums text-muted-foreground">
        {shown === null ? '0 / 0' : `${shown + 1} / ${count}`}
      </span>
    </nav>
  );
}
