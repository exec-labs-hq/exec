import type { Editor } from '@exec-studio/core/editor';
import type { CanvasChromeProps } from '../../model/chrome.js';
import { mediaProvenance, mediaProvenanceLine } from '../../model/media-provenance.js';
import { selectedNodes } from '../../model/selection.js';
import { SectionTitle } from './SectionTitle.js';

function formatDuration(ms: number | undefined): string {
  const seconds = ms !== undefined && Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1000)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function InspectorMedia({
  editor,
  view,
}: { editor: Editor } & Pick<CanvasChromeProps, 'view'>): React.JSX.Element | null {
  const nodes = selectedNodes(editor);
  const media = nodes.length === 1 ? nodes[0]?.media : undefined;
  if (media?.kind !== 'video') return null;

  const provenance = !media.pending && media.hash && media.ext && view.project
    ? mediaProvenanceLine(mediaProvenance(view.project, media.hash, media.kind))
    : null;
  return (
    <section className="space-y-2 border-t border-border p-3" aria-label="Video">
      <SectionTitle>Video</SectionTitle>
      {media.pending || !media.hash || !media.ext ? (
        <p className="type-caption text-muted-foreground">Generating video...</p>
      ) : (
        <div className="flex items-center justify-between gap-2 type-caption text-muted-foreground">
          <span>Duration</span>
          <span className="tabular-nums text-foreground">{formatDuration(media.trimOutMs ?? media.durationMs)}</span>
        </div>
      )}
      {provenance && <p className="type-caption text-muted-foreground">{provenance}</p>}
    </section>
  );
}
