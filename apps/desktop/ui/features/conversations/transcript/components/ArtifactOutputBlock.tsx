import { Button } from '@astryxdesign/core/Button';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import type { GenericContentBlockArtifactProps } from './GenericContentBlocks.js';
import { OUTPUT_RANGE_BYTES, useArtifactOutput } from './useArtifactOutput.js';

export function ArtifactOutputBlock({
  artifactId,
  label,
  mediaType,
  byteCount,
  complete,
}: GenericContentBlockArtifactProps): React.JSX.Element {
  const {
    presentation,
    text,
    rangeOffset,
    loadedBytes,
    totalBytes,
    expanded,
    setExpanded,
    loadingAction,
    loadError,
    actionStatus,
    imageSource,
    loadRange,
    copyText,
    saveCopy,
    openLocal,
    canPreviewImage,
  } = useArtifactOutput({ artifactId, label, mediaType, byteCount, complete });
  const nextOffset = rangeOffset + loadedBytes;
  const loading = loadingAction !== null;

  return (
    <section className="w-full min-w-0 max-w-full border-l border-border py-1 pl-3" aria-label={label}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="type-caption font-medium text-foreground">{label}</p>
        <span className="type-hint normal-case tracking-normal text-muted-foreground">
          {[mediaType, byteCount === null ? null : `${byteCount.toLocaleString()} bytes`, complete ? 'Saved locally' : 'Partial']
            .filter(Boolean)
            .join(' - ')}
        </span>
        {presentation === 'text' && (
          <Button
            label={expanded ? 'Collapse' : 'Inspect'}
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'inspect'}
            isDisabled={loading}
            onClick={() => {
              if (expanded) setExpanded(false);
              else if (text) setExpanded(true);
              else void loadRange(0);
            }}
          />
        )}
        {canPreviewImage && (
          <Button
            label={expanded ? 'Hide preview' : 'Preview'}
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'inspect'}
            isDisabled={loading}
            onClick={() => {
              if (expanded) setExpanded(false);
              else if (imageSource) setExpanded(true);
              else void loadRange(0);
            }}
          />
        )}
        {presentation === 'text' && (
          <Button
            label="Copy"
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'copy'}
            isDisabled={loading}
            onClick={() => { void copyText(); }}
          />
        )}
        {presentation === 'image' && (
          <Button
            label="Open"
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'open'}
            isDisabled={loading}
            onClick={() => { void openLocal(); }}
          />
        )}
        <Button
          label="Save a copy"
          size="sm"
          variant="ghost"
          isLoading={loadingAction === 'save'}
          isDisabled={loading}
          onClick={() => { void saveCopy(); }}
        />
      </div>
      {expanded && presentation === 'text' && (
        <div className="mt-2">
          <pre className="max-h-80 overflow-auto rounded-sm border border-border bg-sidebar px-2.5 py-1.5 type-mono text-foreground whitespace-pre">
            {text}
          </pre>
          <div className="flex items-center gap-1">
            {rangeOffset > 0 && (
              <Button
                label="Previous"
                size="sm"
                variant="ghost"
                isLoading={loadingAction === 'inspect'}
                isDisabled={loading}
                onClick={() => { void loadRange(Math.max(0, rangeOffset - OUTPUT_RANGE_BYTES)); }}
              />
            )}
            {nextOffset < totalBytes && (
              <Button
                label="Load more"
                size="sm"
                variant="ghost"
                isLoading={loadingAction === 'inspect'}
                isDisabled={loading}
                onClick={() => { void loadRange(nextOffset); }}
              />
            )}
            <span className="type-hint normal-case tracking-normal text-muted-foreground">
              Bytes {rangeOffset.toLocaleString()}-{Math.max(rangeOffset, nextOffset - 1).toLocaleString()}
            </span>
          </div>
        </div>
      )}
      {expanded && presentation === 'image' && imageSource && (
        <img
          src={imageSource}
          alt={label}
          className="mt-2 max-h-80 max-w-full rounded-sm border border-border object-contain"
        />
      )}
      {actionStatus && <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground" role="status">{actionStatus}</p>}
      {loadError && <ErrorNotice title="Could not load this saved output." />}
    </section>
  );
}
