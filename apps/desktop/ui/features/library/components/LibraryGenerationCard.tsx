import { useEffect, useState } from 'react';
import { FileImage, Film, Music2, File, ExternalLink } from 'lucide-react';
import { SemanticToken } from '../../../components/SemanticToken.js';
import { resolveLibraryStateTokenTone, type LibraryItem, type LibraryLocation } from '../model/types.js';
import { useGenerationPreview } from '../runtime/useGenerationPreview.js';

export function LibraryGenerationCard({ item, location, opening, onOpen }: {
  item: LibraryItem; location: LibraryLocation | undefined; opening: boolean; onOpen: () => void;
}): React.JSX.Element {
  const preview = useGenerationPreview(item, location);
  const [decodeFailed, setDecodeFailed] = useState(false);
  useEffect(() => setDecodeFailed(false), [preview.url]);
  const Glyph = preview.kind === 'video' ? Film : preview.kind === 'audio' ? Music2 : preview.kind === 'image' ? FileImage : File;
  const isInteractiveMedia = preview.kind === 'video' || preview.kind === 'audio';
  const isSelectable = !isInteractiveMedia && !opening && !item.missing;

  return (
    <article className="group min-w-0 overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline">
      <div
        ref={preview.ref}
        role={isInteractiveMedia ? undefined : 'button'}
        tabIndex={isSelectable ? 0 : undefined}
        aria-label={isInteractiveMedia ? undefined : `Open generation: ${item.title}, ${item.state}`}
        onClick={isSelectable ? onOpen : undefined}
        onKeyDown={isSelectable ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpen();
          }
        } : undefined}
        className={`relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-muted ${
          isInteractiveMedia
            ? ''
            : opening || item.missing
              ? 'cursor-wait opacity-60'
              : 'cursor-pointer transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
        }`}
      >
        {preview.url && !decodeFailed ? preview.kind === 'image' ? (
          <img src={preview.url} onError={() => setDecodeFailed(true)} alt={item.title} loading="lazy" decoding="async" className="h-full w-full object-contain pointer-events-none select-none" />
        ) : preview.kind === 'video' ? (
          <video src={preview.url} onError={() => setDecodeFailed(true)} aria-label={item.title} controls preload="metadata" playsInline className="h-full w-full object-contain" />
        ) : (
          <div className="flex w-full flex-col items-center gap-5 px-4">
            <Music2 className="size-10 text-muted-foreground" aria-hidden="true" />
            <audio src={preview.url} onError={() => setDecodeFailed(true)} aria-label={item.title} controls preload="metadata" className="w-full" />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-muted-foreground">
            <Glyph className="size-8" aria-hidden="true" />
            <span className="type-hint normal-case tracking-normal">{preview.error || decodeFailed ? 'Preview unavailable' : 'Loading preview...'}</span>
          </div>
        )}
      </div>
      <div className="space-y-2.5 p-3">
        <button type="button" disabled={opening || item.missing} onClick={onOpen}
          aria-label={`Open generation: ${item.title}, ${item.state}`}
          className="flex w-full items-center justify-between gap-2 rounded-sm text-left type-caption font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
          <span className="truncate">{item.title}</span><ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate type-hint normal-case tracking-normal text-muted-foreground">{location?.repositoryName ?? 'Project'}</span>
          <SemanticToken tone={resolveLibraryStateTokenTone(item.state)} label={item.state === 'draft' ? 'Draft' : 'Saved'} />
        </div>
      </div>
    </article>
  );
}
