import { Icon } from '@astryxdesign/core/Icon';
import { MicGlyph, MusicGlyph, PreviewGlyph } from '../../../../components/icons/index.js';

export interface EmptyTimelineActionsProps {
  readonly onAddMedia?: (() => void) | undefined;
  readonly onGenerateAudio?: ((kind: 'music' | 'voice') => void) | undefined;
}

export function EmptyTimelineActions({ onAddMedia, onGenerateAudio }: EmptyTimelineActionsProps) {
  const btnClass =
    'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-sm border border-border bg-control px-2.5 py-1 type-caption font-medium text-foreground interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

  return (
    <div
      data-testid="empty-timeline-actions"
      className="flex flex-1 items-center justify-center px-4 py-3 text-center select-none"
    >
      <div className="flex flex-col items-center justify-center gap-2.5 rounded-card border border-dashed border-border bg-card/40 px-4 py-3">
        <span className="type-caption text-muted-foreground">
          Add media, insert a motion block, or generate audio to start.
        </span>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            aria-label="Add media"
            onClick={(ev) => {
              ev.stopPropagation();
              onAddMedia?.();
            }}
            className={btnClass}
          >
            <span aria-hidden="true" className="text-muted-foreground">
              <Icon icon={PreviewGlyph} size="xsm" color="inherit" />
            </span>
            <span>Add media</span>
          </button>
          <button
            type="button"
            aria-label="Generate music"
            onClick={(ev) => {
              ev.stopPropagation();
              onGenerateAudio?.('music');
            }}
            className={btnClass}
          >
            <span aria-hidden="true" className="text-muted-foreground">
              <Icon icon={MusicGlyph} size="xsm" color="inherit" />
            </span>
            <span>Generate music</span>
          </button>
          <button
            type="button"
            aria-label="Generate voice"
            onClick={(ev) => {
              ev.stopPropagation();
              onGenerateAudio?.('voice');
            }}
            className={btnClass}
          >
            <span aria-hidden="true" className="text-muted-foreground">
              <Icon icon={MicGlyph} size="xsm" color="inherit" />
            </span>
            <span>Generate voice</span>
          </button>
        </div>
      </div>
    </div>
  );
}
