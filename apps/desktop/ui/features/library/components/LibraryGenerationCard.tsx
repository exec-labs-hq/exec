import { useEffect, useState } from 'react';
import { FileImage, Film, Music2, File, ExternalLink } from 'lucide-react';
import { SemanticToken } from '../../../components/SemanticToken.js';
import { generationCaption } from '../model/generation-media.js';
import { libraryItemName, resolveLibraryStateTokenTone, type LibraryItem, type LibraryLocation } from '../model/types.js';
import { useGenerationPreview } from '../runtime/useGenerationPreview.js';

export function LibraryGenerationCard({ item, location, opening, onOpen }: {
  item: LibraryItem; location: LibraryLocation | undefined; opening: boolean; onOpen: () => void;
}): React.JSX.Element {
  const preview = useGenerationPreview(item, location);
  const name = libraryItemName(item);
  const [decodeFailed, setDecodeFailed] = useState(false);
  useEffect(() => setDecodeFailed(false), [preview.url]);
  const Glyph = preview.kind === 'video' ? Film : preview.kind === 'audio' ? Music2 : preview.kind === 'image' ? FileImage : File;
  const isInteractiveMedia = preview.kind === 'video' || preview.kind === 'audio';
  const isSelectable = !isInteractiveMedia && !opening && !item.missing;

  return (
    <article className="group flex min-w-0 flex-col overflow-hidden rounded-sm border border-border bg-card shadow-inset-hairline transition-colors duration-(--duration-fast) hover:border-border-strong">
      <div
        ref={preview.ref}
        role={isInteractiveMedia ? undefined : 'button'}
        tabIndex={isSelectable ? 0 : undefined}
        aria-label={isInteractiveMedia ? undefined : `Preview image: ${name}`}
        onClick={isSelectable ? onOpen : undefined}
        onKeyDown={isSelectable ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpen();
          }
        } : undefined}
        className={`relative flex aspect-video items-center justify-center overflow-hidden border-b border-border/60 bg-muted/40 ${
          isInteractiveMedia
            ? ''
            : opening || item.missing
              ? 'cursor-wait opacity-60'
              : 'cursor-pointer transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
        }`}
      >
        {preview.url && !decodeFailed ? preview.kind === 'image' ? (
          <img src={preview.url} onError={() => setDecodeFailed(true)} alt={name} loading="lazy" decoding="async" className="h-full w-full object-contain pointer-events-none select-none" />
        ) : preview.kind === 'video' ? (
          <video src={preview.url} onError={() => setDecodeFailed(true)} aria-label={name} controls preload="metadata" playsInline className="h-full w-full object-contain" />
        ) : (
          <div className="flex h-full w-full flex-col items-center px-2 pb-1.5">
            <span className="flex min-h-0 flex-1 items-center justify-center" aria-hidden="true">
              <Music2 className="size-5 text-muted-foreground" />
            </span>
            <audio src={preview.url} onError={() => setDecodeFailed(true)} aria-label={name} controls preload="metadata" className="h-7 w-full shrink-0" />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 px-2 text-center text-muted-foreground">
            <Glyph className="size-4" aria-hidden="true" />
            <span className="type-hint normal-case tracking-normal">{preview.error || decodeFailed ? 'Preview unavailable' : 'Loading preview...'}</span>
          </div>
        )}
      </div>
      <button
        type="button"
        disabled={opening || item.missing}
        onClick={onOpen}
        aria-label={`Open generation: ${name}, ${item.state}`}
        className="flex w-full items-center justify-between gap-1.5 px-2.5 py-1.5 text-left outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <Glyph className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate type-hint normal-case tracking-normal font-medium text-foreground">{name}</span>
            <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">{generationCaption(item.relativePath, item.durationMs)}</span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {item.state === 'draft' && (
            <SemanticToken tone={resolveLibraryStateTokenTone(item.state)} label="Draft" />
          )}
          <ExternalLink className="size-3 shrink-0 text-muted-foreground/70 opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-within:opacity-100" aria-hidden="true" />
        </span>
      </button>
    </article>
  );
}
