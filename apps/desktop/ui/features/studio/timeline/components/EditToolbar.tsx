import type { Fps } from 'exec-video/model';
import { IconAction } from '../../../../components/IconAction.js';
import { CopyGlyph, ForgetGlyph, RippleGlyph, SelectionGlyph, SnapGlyph, SplitClipGlyph } from '../../../../components/icons/index.js';
import type { ClipRange } from '../model/clip-range.js';
import { formatFrameSeconds } from '../model/time-format.js';

/** What the toolbar reads and does; the dock owns all of it, so the toolbar holds no state of its own. */
export interface EditTools {
  readonly snap: boolean;
  readonly ripple: boolean;
  /** Duplicate acts on selected clips; Split can act on the clip under the playhead. */
  readonly hasSelection: boolean;
  readonly canDeleteTrack?: boolean;
  readonly rangeTool?: {
    readonly active: boolean;
    readonly range: ClipRange | null;
    readonly fps: Fps;
    readonly ready: boolean;
    readonly canSplit: boolean;
    readonly onToggle: () => void;
  } | undefined;
  readonly onSplit: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
  readonly onToggleSnap: () => void;
  readonly onToggleRipple: () => void;
}

/**
 * The cut's tools in one strip above the lanes, so every edit the keyboard offers is also in plain sight:
 * split, duplicate and delete, then the two modes that change how an edit lands (magnet snapping, ripple).
 */
export function EditToolbar({ snap, ripple, hasSelection, canDeleteTrack = false, rangeTool, onSplit, onDuplicate, onDelete, onToggleSnap, onToggleRipple }: EditTools) {
  const ranging = rangeTool?.active === true;
  const splitLabel = ranging ? 'Split range' : 'Split at playhead';
  const deleteLabel = ranging ? 'Delete range' : canDeleteTrack ? 'Delete track' : 'Delete';
  return (
    <div role="toolbar" aria-label="Edit tools" data-testid="timeline-edit-toolbar"
      className="flex h-8 shrink-0 items-center gap-0.5 border-b border-border bg-canvas-panel px-2 select-none">
      {rangeTool && <IconAction size="compact" tone={ranging ? 'active' : 'default'} ariaPressed={ranging} label="Range tool"
        tooltip="Range tool (drag a clip or mark with I and O)" icon={SelectionGlyph} onClick={rangeTool.onToggle} />}
      <IconAction size="compact" label={splitLabel} tooltip={`${splitLabel} (S)`} icon={SplitClipGlyph} disabled={ranging && !rangeTool?.canSplit} onClick={onSplit} />
      <IconAction size="compact" label="Duplicate" tooltip="Duplicate (Cmd+D)" icon={CopyGlyph} disabled={ranging || !hasSelection} onClick={onDuplicate} />
      <IconAction size="compact" tone="danger" label={ranging ? deleteLabel : 'Delete'} tooltip={`${deleteLabel} (Del)`} icon={ForgetGlyph}
        disabled={ranging ? !rangeTool?.ready : !hasSelection && !canDeleteTrack} onClick={onDelete} />
      <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
      <IconAction size="compact" tone={snap ? 'active' : 'default'} ariaPressed={snap} label="Snap" tooltip="Snap to clips and playhead (N)" icon={SnapGlyph} onClick={onToggleSnap} />
      <IconAction size="compact" tone={ripple ? 'active' : 'default'} ariaPressed={ripple} label="Ripple" tooltip="Ripple: later clips follow an edit (R)" icon={RippleGlyph} onClick={onToggleRipple} />
      {rangeTool?.active && (
        <output aria-live={rangeTool.ready ? 'polite' : 'off'} className="ml-1.5 min-w-0 truncate type-micro text-muted-foreground tabular-nums">
          {rangeTool.range ? <>
            Start <span className="text-foreground">{formatFrameSeconds(rangeTool.range.start, rangeTool.fps)}</span>{' '}
            End <span className="text-foreground">{formatFrameSeconds(rangeTool.range.end, rangeTool.fps)}</span>
          </> : 'Drag across a clip'}
        </output>
      )}
    </div>
  );
}
