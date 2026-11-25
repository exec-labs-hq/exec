import type { Clip, Timeline } from 'exec-video/model';
import { formatTimecode } from '../model/time-format.js';

/** A clip's name, or what it is when the agent or the person never named it. */
function clipLabel(clip: Clip): string {
  if (clip.name) return clip.name;
  return clip.type === 'media' ? clip.mediaKind : clip.type;
}

/**
 * The cut as an outline: every track with its clips in time order, the same ones the lanes draw. It is the way
 * to find and select a clip that is off-screen, tiny, or buried under another, without hunting for it on the timeline.
 */
export function LayersList({ timeline, selection, onSelectClip }: {
  readonly timeline: Timeline;
  readonly selection: ReadonlySet<string>;
  readonly onSelectClip: (clipId: string) => void;
}) {
  const { fps } = timeline.settings;
  if (timeline.clips.length === 0) {
    return <p className="px-4 py-8 text-center type-caption text-muted-foreground">Nothing on the timeline yet.</p>;
  }
  return (
    <ul aria-label="Layers" className="flex flex-col gap-2.5 p-3">
      {timeline.tracks.map((track) => {
        const clips = timeline.clips.filter((clip) => clip.track === track.id).sort((a, b) => a.start - b.start);
        if (clips.length === 0) return null;
        return (
          <li key={track.id} aria-label={track.name} className="space-y-1.5">
            <p className="truncate px-1 type-hint normal-case tracking-normal font-medium text-muted-foreground" title={track.name}>
              {track.name}
            </p>
            <ul className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
              {clips.map((clip) => {
                const selected = selection.has(clip.id);
                return (
                  <li key={clip.id}>
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onSelectClip(clip.id)}
                      className={`flex min-h-8 w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left type-caption outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                        selected ? 'bg-primary/10 font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{clipLabel(clip)}</span>
                      <span className="shrink-0 type-micro text-muted-foreground tabular-nums">{formatTimecode(clip.start, fps)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}
