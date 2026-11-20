import { useMemo, useState, type DragEvent as ReactDragEvent } from 'react';
import { Film, Image as ImageIcon, Music, Plus, Search } from 'lucide-react';
import type { ClipMediaKind } from 'exec-video/model';
import { studioMediaDerivedSource, studioMediaPreviewSource } from '../../../../platform/tauri/studio/media.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { ASSETS_TRAY_WIDTH, TIMELINE_ASSET_MIME } from '../model/layout.js';

export interface AssetsTrayProps {
  readonly projectId: string;
  readonly assets: readonly TimelineAssetItem[];
  readonly onAddAsset: (item: TimelineAssetItem) => void;
}

type AssetFilter = 'all' | ClipMediaKind;

const FILTERS: ReadonlyArray<{ readonly id: AssetFilter; readonly label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Img' },
  { id: 'video', label: 'Vid' },
  { id: 'audio', label: 'Aud' },
];

function assetThumbUrl(projectId: string, item: TimelineAssetItem): string | null {
  if (item.mediaKind === 'image') {
    const ext = item.ext.toLowerCase();
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif') {
      return studioMediaPreviewSource(projectId, item.hash, ext);
    }
    return null;
  }
  if (item.mediaKind === 'video') {
    return studioMediaDerivedSource(projectId, item.hash, 'poster-v1.jpg');
  }
  return null;
}

function formatSec(durationMs?: number): string {
  if (!durationMs || durationMs <= 0) return '3.0s';
  return `${(durationMs / 1000).toFixed(1)}s`;
}

export function AssetsTray({ projectId, assets, onAddAsset }: AssetsTrayProps) {
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((item) => {
      if (filter !== 'all' && item.mediaKind !== filter) return false;
      return !q || item.name.toLowerCase().includes(q);
    });
  }, [assets, filter, query]);

  const onDragStart = (event: ReactDragEvent<HTMLDivElement>, item: TimelineAssetItem) => {
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(TIMELINE_ASSET_MIME, JSON.stringify({ items: [item] }));
  };

  return (
    <aside
      data-testid="timeline-assets-tray"
      aria-label="Project media assets"
      style={{ width: `${ASSETS_TRAY_WIDTH}px` }}
      className="flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-canvas-panel select-none"
    >
      <div className="flex flex-col gap-1.5 border-b border-border p-2">
        <div className="flex items-center gap-1.5 rounded-sm border border-border bg-muted px-2 py-1">
          <Search size={11} className="shrink-0 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search assets"
            placeholder="Search media"
            value={query}
            onChange={(ev) => setQuery(ev.currentTarget.value)}
            className="min-w-0 flex-1 bg-transparent type-micro text-foreground placeholder:text-muted-foreground outline-none"
          />
        </div>
        <div role="tablist" aria-label="Asset kind filter" className="grid grid-cols-4 gap-0.5 rounded-sm bg-muted p-0.5">
          {FILTERS.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={`rounded-compact-control py-0.5 text-center type-micro transition-colors duration-(--duration-fast) ${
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
        {filtered.length === 0 ? (
          <p className="px-2 py-4 text-center type-micro text-muted-foreground">
            No matching media on canvas.
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            {filtered.map((item) => {
              const key = item.nodeId ?? item.hash;
              const thumb = assetThumbUrl(projectId, item);
              return (
                <div
                  key={key}
                  draggable
                  data-asset-key={key}
                  onDragStart={(ev) => onDragStart(ev, item)}
                  className="group flex items-center gap-2 rounded-sm px-1.5 py-1 transition-colors duration-(--duration-fast) hover:bg-accent cursor-grab"
                >
                  <div className="flex h-7 w-10 shrink-0 items-center justify-center overflow-hidden rounded-compact-control border border-border bg-secondary text-muted-foreground">
                    {thumb ? (
                      <img src={thumb} alt="" className="h-full w-full object-cover" loading="lazy" />
                    ) : item.mediaKind === 'video' ? (
                      <Film size={12} />
                    ) : item.mediaKind === 'audio' ? (
                      <Music size={12} />
                    ) : (
                      <ImageIcon size={12} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate type-micro font-medium text-foreground">{item.name}</p>
                    <p className="type-micro text-muted-foreground tabular-nums">{formatSec(item.durationMs)}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Add ${item.name} to timeline`}
                    onClick={() => onAddAsset(item)}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-compact-control text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 hover:bg-control hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
                  >
                    <Plus size={11} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
