import { Icon, type IconType } from '@astryxdesign/core/Icon';

import {
  AgentGlyph, AgentSettingsGlyph, BrowserGlyph, CanvasGlyph, CreatePullRequestGlyph, ExportGlyph, LayersGlyph,
  MicGlyph, MotionGlyph, ReviewGlyph, SaveGlyph, TaskListGlyph, TemplateGlyph, WavesGlyph,
} from '../../../components/icons/index.js';

/** The steps whose body is a short list of facts. */
export type PointStep = 'welcome' | 'projects' | 'canvas' | 'video' | 'plans';

/** One mark per fact, in the order `STEP_COPY` lists them. Kept here because icons are presentation, not copy. */
const MARKS: Readonly<Record<PointStep, readonly IconType[]>> = {
  welcome: [MicGlyph, AgentSettingsGlyph, CanvasGlyph],
  projects: [AgentGlyph, BrowserGlyph, CreatePullRequestGlyph],
  canvas: [LayersGlyph, MotionGlyph, SaveGlyph],
  video: [WavesGlyph, TemplateGlyph, ExportGlyph],
  plans: [TaskListGlyph, ReviewGlyph, CreatePullRequestGlyph],
};

/**
 * A step's short facts, each led by a quiet icon tile. No ticks, which read as finished tasks,
 * and no rules between rows: spacing alone groups them.
 */
export function StepPoints({ step, points }: { step: PointStep; points: readonly string[] }): React.JSX.Element | null {
  if (points.length === 0) return null;
  return (
    <ul className="flex flex-col gap-3">
      {points.map((point, index) => {
        const mark = MARKS[step][index] ?? AgentGlyph;
        return (
          <li key={point} className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/60 text-foreground/80 shadow-inset-hairline"
            >
              <Icon icon={mark} size="xsm" color="inherit" />
            </span>
            <span className="type-caption text-foreground">{point}</span>
          </li>
        );
      })}
    </ul>
  );
}
