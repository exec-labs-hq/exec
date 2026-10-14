import { useEffect, useState, type ComponentType } from 'react';
import { Button } from '@astryxdesign/core/Button';

import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import { getHarnessItemContentBlocks } from '../../../../platform/tauri/harness/snapshots.js';
import { genericContentFallback } from '../model/harness-transcript/public.js';
import { isHiddenBlock, presentBlock } from '../model/tool-presentation.js';

export interface GenericContentBlockArtifactProps {
  artifactId: string;
  label: string;
  mediaType: string | null;
  byteCount: number | null;
  complete: boolean;
}

interface GenericContentBlocksProps {
  item: HarnessLedgerItem;
  ArtifactBlock: ComponentType<GenericContentBlockArtifactProps>;
}

export function GenericContentBlocks({
  item,
  ArtifactBlock,
}: GenericContentBlocksProps): React.JSX.Element | null {
  const [blocks, setBlocks] = useState(item.contentBlocks);
  const [hasMore, setHasMore] = useState(item.contentBlocksTruncated);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setBlocks(item.contentBlocks);
    setHasMore(item.contentBlocksTruncated);
    setLoadFailed(false);
  }, [item.id, item.contentBlocks, item.contentBlocksTruncated]);

  if (blocks.length === 0 && !hasMore) return null;
  const loadMore = async (): Promise<void> => {
    if (loading || !hasMore) return;
    setLoading(true);
    setLoadFailed(false);
    try {
      const page = await getHarnessItemContentBlocks(
        item.id,
        blocks.at(-1)?.ordinal ?? -1,
      );
      setBlocks((current) => [...current, ...page.blocks]);
      setHasMore(page.hasMore);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  };
  // The primary renderer already shows the item's own text. Repeating it as a
  // block is what printed every assistant reply twice.
  const visible = blocks.filter((block) => !isHiddenBlock(block));
  if (visible.length === 0 && !hasMore) return null;
  return (
    <div className="flex w-full min-w-0 max-w-full flex-col gap-1">
      {visible.map((block) => {
        const fallback = genericContentFallback(block);
        if (block.storage.kind === 'artifact') {
          return (
            <ArtifactBlock
              key={block.id}
              artifactId={block.storage.artifactId}
              label={fallback.label}
              mediaType={block.mediaType}
              byteCount={block.byteCount}
              complete={block.complete}
            />
          );
        }
        const presented = presentBlock(block);
        return (
          <details key={block.id} className="group border-l border-border py-0.5 pl-3">
            <summary className="interactive-surface flex cursor-pointer list-none items-center gap-2 rounded-sm py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {/* The raw semantic type is support data, never user copy. */}
              <span className="type-caption font-medium text-foreground" title={presented.semanticType}>
                {presented.title}
              </span>
              {!fallback.complete && <span className="type-hint normal-case tracking-normal text-muted-foreground">Partial</span>}
            </summary>
            {presented.lines.length > 0 && (
              <div className="mt-0.5 flex flex-col gap-0.5">
                {presented.lines.map((line, index) => (
                  <span
                    key={`${index}:${line.text}`}
                    className={`truncate ${presented.monospace ? 'type-mono' : 'type-caption'} text-muted-foreground`}
                  >
                    {line.text === '' ? '\u00a0' : line.text}
                  </span>
                ))}
              </div>
            )}
            {fallback.metadataKeys.length > 0 && (
              <p className="type-hint normal-case tracking-normal text-muted-foreground">
                Metadata: {fallback.metadataKeys.join(', ')}
              </p>
            )}
            {fallback.localOutput && (
              <p className="type-hint normal-case tracking-normal text-muted-foreground">Local output saved</p>
            )}
          </details>
        );
      })}
      {hasMore && (
        <div className="border-l border-border py-1 pl-3">
          <Button
            label="Load more saved content"
            size="sm"
            variant="ghost"
            isLoading={loading}
            isDisabled={loading}
            onClick={() => { void loadMore(); }}
          />
        </div>
      )}
      {loadFailed && (
        <p className="type-hint border-l border-border py-1 pl-3 normal-case tracking-normal text-muted-foreground">
          Additional saved content could not be loaded.
        </p>
      )}
    </div>
  );
}
