import { useMemo, useState } from 'react';
import { Layers, Plus, Search, Sparkles, X } from 'lucide-react';
import { getBlockPreviewUrl, type BlockBrand, type BlockMeta } from 'exec-video/blocks';
import type { Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import {
  BLOCK_FAMILY_TABS,
  buildInsertMotionBlockOps,
  filterMotionBlocks,
  type GalleryFamilyFilter,
} from '../model/motion-gallery.js';

export interface BlockGalleryProps {
  readonly timeline: Timeline;
  readonly playheadFrame: number;
  readonly brand?: BlockBrand | undefined;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onClose?: () => void;
}

function formatBlockSec(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

export function BlockGallery({
  timeline,
  playheadFrame,
  brand,
  onDispatchOps,
  onClose,
}: BlockGalleryProps) {
  const [family, setFamily] = useState<GalleryFamilyFilter>('all');
  const [query, setQuery] = useState('');

  const blocks = useMemo<readonly BlockMeta[]>(
    () => filterMotionBlocks(query, family),
    [query, family],
  );

  const handleInsert = (blockId: string) => {
    const ops = buildInsertMotionBlockOps({
      blockId,
      timeline,
      playheadFrame,
      ...(brand !== undefined ? { brand } : {}),
    });
    if (ops.length > 0) {
      onDispatchOps(ops);
      onClose?.();
    }
  };

  return (
    <section
      data-testid="timeline-block-gallery"
      aria-label="Motion block gallery"
      className="flex h-full w-72 shrink-0 flex-col overflow-hidden border-r border-border bg-floating-panel shadow-floating select-none"
    >
      <div className="flex items-center justify-between border-b border-border px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 type-micro font-medium text-foreground">
          <Sparkles size={12} className="text-primary" />
          <span>Motion blocks</span>
          <span className="rounded-compact-control bg-muted px-1.5 py-0.5 text-muted-foreground tabular-nums">
            {blocks.length}
          </span>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Close motion gallery"
            onClick={onClose}
            className="inline-flex h-5 w-5 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
          >
            <X size={12} />
          </button>
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-b border-border p-2">
        <div className="flex items-center gap-1.5 rounded-sm border border-border bg-muted px-2 py-1">
          <Search size={11} className="shrink-0 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search motion blocks"
            placeholder="Search blocks"
            value={query}
            onChange={(ev) => setQuery(ev.currentTarget.value)}
            className="min-w-0 flex-1 bg-transparent type-micro text-foreground placeholder:text-muted-foreground outline-none"
          />
        </div>
        <div role="tablist" aria-label="Motion block family filter" className="flex flex-wrap gap-0.5 rounded-sm bg-muted p-0.5">
          {BLOCK_FAMILY_TABS.map((tab) => {
            const active = family === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                data-family-tab={tab.id}
                aria-selected={active}
                onClick={() => setFamily(tab.id)}
                className={`rounded-compact-control px-1.5 py-0.5 type-micro transition-colors duration-(--duration-fast) ${
                  active ? 'bg-control font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {blocks.length === 0 ? (
          <p className="px-2 py-4 text-center type-micro text-muted-foreground">
            No motion blocks match your filter.
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {blocks.map((block) => (
              <button
                key={block.id}
                type="button"
                data-block-id={block.id}
                data-insert-block={block.id}
                aria-label={`Add ${block.name} at playhead`}
                onClick={() => handleInsert(block.id)}
                className="group flex w-full items-center gap-2 rounded-sm px-1.5 py-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
              >
                <div className="flex h-7 w-10 shrink-0 items-center justify-center overflow-hidden rounded-compact-control border border-border bg-secondary text-muted-foreground">
                  {block.previewPending ? (
                    <Layers size={12} />
                  ) : (
                    <img src={getBlockPreviewUrl(block.id)} alt="" className="h-full w-full object-cover" loading="lazy" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate type-micro font-medium text-foreground">{block.name}</span>
                    <span className="shrink-0 type-micro text-muted-foreground tabular-nums">
                      {formatBlockSec(block.defaultMs)}
                    </span>
                  </div>
                  <p className="truncate type-micro text-muted-foreground">{block.blurb}</p>
                </div>
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-compact-control text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100">
                  <Plus size={11} />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
