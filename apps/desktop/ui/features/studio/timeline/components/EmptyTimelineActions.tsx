import { Film, Mic, Music } from 'lucide-react';

export interface EmptyTimelineActionsProps {
  readonly onAddMedia?: (() => void) | undefined;
  readonly onGenerateAudio?: ((kind: 'music' | 'voice') => void) | undefined;
}

export function EmptyTimelineActions({ onAddMedia, onGenerateAudio }: EmptyTimelineActionsProps) {
  const btnClass =
    'inline-flex items-center gap-1.5 rounded-sm border border-border bg-control px-2.5 py-1 type-caption font-medium text-foreground transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';

  return (
    <div
      data-testid="empty-timeline-actions"
      className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 py-6 text-center select-none"
    >
      <span className="type-caption text-muted-foreground">
        No tracks yet. Add media from your device or canvas, or generate audio to start cutting.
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
          <Film size={12} className="text-muted-foreground" />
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
          <Music size={12} className="text-muted-foreground" />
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
          <Mic size={12} className="text-muted-foreground" />
          <span>Generate voice</span>
        </button>
      </div>
    </div>
  );
}
