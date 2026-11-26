import { IconAction } from '../../../../../components/IconAction.js';
import { CheckGlyph, ChevronsDownGlyph, ChevronsUpGlyph } from '../../../../../components/icons/index.js';
import { SemanticToken } from '../../../../../components/SemanticToken.js';
import type { Fps, SceneStatus, StoryboardScene } from 'exec-video/model';
import { approvalLabel, sceneTimingLabel } from '../../model/storyboard-ui.js';

const TONE = { none: 'neutral', approved: 'success', stale: 'warning' } as const;

/** One scene as a row: its position, beat, timing and approval, with reorder and approve at the end. */
export function StoryboardSceneRow({ index, count, scene, status, fps, selected, onSelect, onMove, onApprove }: {
  readonly index: number; readonly count: number; readonly scene: StoryboardScene; readonly status: SceneStatus; readonly fps: Fps;
  readonly selected: boolean; readonly onSelect: () => void; readonly onMove: (to: number) => void; readonly onApprove: () => void;
}) {
  const open = status.feedback.filter((f) => !f.resolved).length;
  return (
    <li data-testid={`storyboard-scene-${scene.id}`} data-scene-id={scene.id} data-approval={status.approval}
      className={`relative flex items-center gap-2 px-3 py-2 ${selected ? 'bg-muted/60' : ''}`}>
      <button type="button" aria-pressed={selected} aria-label={`Scene ${index + 1}: ${scene.beat}`} onClick={onSelect}
        className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none interactive-surface after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span aria-hidden className="w-4 shrink-0 text-center type-hint tabular-nums text-muted-foreground">{index + 1}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate type-caption font-semibold text-foreground">{scene.beat}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 type-hint normal-case tracking-normal text-muted-foreground">
            <span className="tabular-nums">{sceneTimingLabel(scene, status, fps)}</span>
            <span>{scene.clipIds.length === 1 ? '1 clip' : `${scene.clipIds.length} clips`}</span>
            {open > 0 && <span>{open === 1 ? '1 note' : `${open} notes`}</span>}
          </span>
        </span>
        <SemanticToken tone={TONE[status.approval]} label={approvalLabel(status)} />
      </button>
      <span className="relative z-10 flex shrink-0 items-center">
        <IconAction size="compact" label={`Move scene ${index + 1} up`} icon={ChevronsUpGlyph} disabled={index === 0} onClick={() => onMove(index - 1)} />
        <IconAction size="compact" label={`Move scene ${index + 1} down`} icon={ChevronsDownGlyph} disabled={index === count - 1} onClick={() => onMove(index + 1)} />
        <IconAction size="compact" label={`Approve scene ${index + 1}`} tooltip={status.kind === 'plan' ? 'Approve this plan' : 'Approve this version'} icon={CheckGlyph} tone={status.approval === 'approved' ? 'active' : 'default'}
          disabled={status.approval === 'approved'} onClick={onApprove} />
      </span>
    </li>
  );
}
