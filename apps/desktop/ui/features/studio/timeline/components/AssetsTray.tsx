import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClipMediaKind } from 'exec-video/model';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { ModeToggle } from '../../../../components/ModeToggle.js';
import { NoResultsGlyph, PreviewGlyph, RecentsGlyph } from '../../../../components/icons/index.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { ASSETS_TRAY_WIDTH } from '../model/layout.js';
import { useAudioPreview } from '../runtime/useAudioPreview.js';
import { GeneratedAudioSection, type PlaceGeneratedAudio } from './GeneratedAudioSection.js';
import { LibraryEmptyState, LibrarySearch } from './LibraryPanel.js';
import { ProjectMediaRow } from './ProjectMediaRow.js';

export interface AssetsTrayProps {
  readonly projectId: string;
  readonly assets: readonly TimelineAssetItem[];
  readonly generatedAudio?: { readonly clientId: string; readonly onPlace?: PlaceGeneratedAudio | undefined } | undefined;
  readonly onAddAsset: (item: TimelineAssetItem) => void;
  readonly previewEnabled?: boolean;
}

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
] as const;

const SOURCES = [
  { value: 'project', label: 'This video', glyph: PreviewGlyph },
  { value: 'generated', label: 'Generated', glyph: RecentsGlyph },
] as const;

export function AssetsTray({ projectId, assets, generatedAudio, onAddAsset, previewEnabled = true }: AssetsTrayProps) {
  const preview = useAudioPreview(projectId, previewEnabled);
  const [source, setSource] = useState<'project' | 'generated'>('project');
  const showGenerated = source === 'generated' && generatedAudio;
  const activeSource = showGenerated ? 'generated' : 'project';
  const [filter, setFilter] = useState<'all' | ClipMediaKind>('all');
  const [query, setQuery] = useState('');
  const filterRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((item) => (
      (filter === 'all' || item.mediaKind === filter) && (!q || item.name.toLowerCase().includes(q))
    ));
  }, [assets, filter, query]);
  const { state: previewState, stop: stopPreview } = preview;
  const previewId = previewState?.id;
  const showProject = !showGenerated;
  useLayoutEffect(() => {
    if (showProject && previewId && !filtered.some((item) => (item.nodeId ?? item.hash) === previewId)) {
      stopPreview();
    }
  }, [filtered, previewId, showProject, stopPreview]);

  const selectFilter = (next: 'all' | ClipMediaKind) => {
    if (filter !== next) {
      preview.stop();
      setFilter(next);
    }
  };

  return (
    <aside
      data-testid="timeline-assets-tray"
      aria-label="Project media assets"
      style={{ width: ASSETS_TRAY_WIDTH }}
      className="flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-canvas-panel select-none"
    >
      <header className="shrink-0 space-y-2.5 border-b border-border px-3 py-2.5">
        <h2 className="type-caption font-semibold text-foreground">Media</h2>
        {generatedAudio && (
          <ModeToggle
            ariaLabel="Media source"
            value={activeSource}
            items={SOURCES}
            showLabels
            className="w-full"
            onChange={(next) => {
              if (next !== activeSource) {
                preview.stop();
                setSource(next);
              }
            }}
          />
        )}
      </header>
      {preview.state?.status === 'error' && (
        <div className="px-3 pt-2.5">
          <ErrorNotice title="Could not play this audio" description="Try again." onDismiss={preview.stop} />
        </div>
      )}
      {showGenerated ? (
        <GeneratedAudioSection
          key={`${projectId}:${showGenerated.clientId}`}
          projectId={projectId}
          clientId={showGenerated.clientId}
          onPlace={showGenerated.onPlace}
          preview={previewEnabled ? preview : undefined}
        />
      ) : (
        <>
          <div className="shrink-0 space-y-2 px-3 pt-2.5 pb-1.5">
            <LibrarySearch
              label="Search assets"
              placeholder="Search media"
              value={query}
              onChange={(value) => { preview.stop(); setQuery(value); }}
            />
            <div role="radiogroup" aria-label="Asset kind filter" className="flex flex-wrap gap-1">
              {FILTERS.map(({ id, label }, index) => {
                const selected = filter === id;
                return (
                  <button
                    key={id}
                    ref={(el) => { filterRefs.current[index] = el; }}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => selectFilter(id)}
                    onKeyDown={(event) => {
                      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                      event.preventDefault();
                      const nextIndex = event.key === 'Home' ? 0
                        : event.key === 'End' ? FILTERS.length - 1
                          : (index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + FILTERS.length) % FILTERS.length;
                      const next = FILTERS[nextIndex];
                      if (!next) return;
                      selectFilter(next.id);
                      filterRefs.current[nextIndex]?.focus();
                    }}
                    className={`h-7 cursor-pointer rounded-sm px-2.5 type-button transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      selected ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="quiet-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-3">
            {filtered.length > 0 ? (
              <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
                <ul className="divide-rows">
                  {filtered.map((item) => (
                    <ProjectMediaRow
                      key={item.nodeId ?? item.hash}
                      projectId={projectId}
                      item={item}
                      onAdd={onAddAsset}
                      preview={previewEnabled ? preview : undefined}
                    />
                  ))}
                </ul>
              </div>
            ) : assets.length > 0 ? (
              <LibraryEmptyState
                icon={NoResultsGlyph}
                title="No matching media"
                description="Try a different search or filter."
                onReset={() => { setFilter('all'); setQuery(''); }}
              />
            ) : (
              <LibraryEmptyState
                icon={PreviewGlyph}
                title="No media in this video"
                description="Import files from Add to use them in your timeline."
              />
            )}
          </div>
        </>
      )}
    </aside>
  );
}
