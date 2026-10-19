import { useLayoutEffect, useMemo, useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ArtifactsGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
} from '../../settings/public.js';
import { LibraryGenerationSkeleton } from '../components/LibraryGenerationSkeleton.js';
import { LibraryGenerationGallery } from '../components/LibraryGenerationGallery.js';
import { LibraryCollapsibleProjectGroup } from '../components/LibraryCollapsibleProjectGroup.js';
import { LibraryFilesExplorer } from '../components/LibraryFilesExplorer.js';
import { LibraryOverviewPanel } from '../components/LibraryOverviewPanel.js';
import {
  LibraryFilesSkeleton,
  LibraryGroupListSkeleton,
  LibraryOverviewSkeleton,
} from '../components/LibrarySkeletons.js';
import { LibraryTabBar } from '../components/LibraryTabBar.js';
import { LibraryToolbar } from '../components/LibraryToolbar.js';
import { selectLibraryItems } from '../model/filter-items.js';
import type {
  LibraryFilters,
  LibraryItem,
  LibraryLocation,
  LibraryStateFilter,
  LibraryTab,
} from '../model/types.js';

export interface LibraryViewProps {
  locations: readonly LibraryLocation[];
  items: readonly LibraryItem[];
  filters: LibraryFilters;
  onFiltersChange: (next: LibraryFilters) => void;
  loading: boolean;
  errors: readonly string[];
  truncated: boolean;
  onRetry: () => void;
  openingId: string | null;
  error?: string | null;
  scrollTop?: number;
  onScrollTopChange?: (scrollTop: number) => void;
  onOpen: (item: LibraryItem) => void;
}

export function LibraryView(props: LibraryViewProps): React.JSX.Element {
  const {
    locations,
    items,
    filters,
    onFiltersChange,
    loading,
    errors,
    onRetry,
    openingId,
    error,
    scrollTop = 0,
    onScrollTopChange,
    onOpen,
  } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const locationByKey = useMemo(() => new Map(locations.map(l => [l.key, l])), [locations]);
  const selection = useMemo(() => selectLibraryItems(items, locations, filters), [items, locations, filters]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container || container.scrollTop === scrollTop) return;
    container.scrollTop = scrollTop;
  }, [scrollTop, items, filters]);

  const hasLocations = locations.length > 0;
  const hasQuery = filters.query.trim().length > 0;
  const activeState: LibraryStateFilter = filters.state ?? 'all';
  const hasStateFilter = (filters.tab === 'artifact' || filters.tab === 'canvas') && activeState !== 'all';
  const isFilesTab = filters.tab === 'files';
  const activeTabGroups =
    filters.tab === 'generation' ? selection.generationGroups : filters.tab === 'artifact' ? selection.artifactGroups : filters.tab === 'canvas' ? selection.canvasGroups : selection.fileGroups;
  const activeTabItemCount = activeTabGroups.reduce((sum, group) => sum + group.items.length, 0);
  const filesScopeKey = `${filters.repositoryId ?? 'all'}:${filters.query.trim()}`;

  return (
    <div
      ref={scrollRef}
      aria-busy={loading}
      onScroll={event => onScrollTopChange?.(event.currentTarget.scrollTop)}
      className={`flex h-full min-h-0 flex-1 flex-col bg-background text-foreground ${
        isFilesTab ? 'overflow-hidden' : 'overflow-y-auto overscroll-contain'
      }`}
    >
      <main
        className={`mx-auto flex w-full max-w-[1120px] flex-col gap-6 px-6 pt-8 sm:px-8 md:px-10 ${
          isFilesTab ? 'min-h-0 flex-1 pb-6' : 'min-h-full pb-16'
        } [&>section]:mt-0`}
      >
        <header className="flex shrink-0 flex-col gap-4">
          <div className="flex flex-col items-start gap-2 pb-1 text-left">
            <div className="flex items-center gap-2.5">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-primary/20 bg-primary/10 text-primary">
                <Icon icon={ArtifactsGlyph} size="md" color="inherit" />
              </div>
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">Library</h1>
            </div>
            <p className="type-caption text-muted-foreground">Files, generations, artifacts, and canvases across your projects.</p>
          </div>
          <LibraryTabBar
            activeTab={filters.tab}
            counts={selection.counts}
            hideCounts={loading && items.length === 0}
            onTabChange={(tab: LibraryTab) => onFiltersChange({ ...filters, tab, state: 'all' })}
          />
          {filters.tab !== 'overview' && (
            <LibraryToolbar locations={locations} filters={filters} stateCounts={selection.stateCounts} onFiltersChange={onFiltersChange} />
          )}
        </header>

        {error && <SettingsError message={error} />}
        {errors.length > 0 && <SettingsError message={errors[0]!} action={{ label: 'Retry', onClick: onRetry }} />}

        {!hasLocations ? (
          <SettingsGroup>
            <SettingsEmpty title="No project folders yet" description="Add a project repository to browse its files, generations, artifacts, and canvases here." />
          </SettingsGroup>
        ) : loading && items.length === 0 ? (
          filters.tab === 'overview' ? <LibraryOverviewSkeleton /> : isFilesTab ? <LibraryFilesSkeleton /> : filters.tab === 'generation' ? <LibraryGenerationSkeleton /> : <LibraryGroupListSkeleton />
        ) : (
          <>
            <div className={isFilesTab ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} hidden={!isFilesTab}>
              {hasQuery && selection.fileGroups.length === 0 ? (
                <SettingsGroup action={<SettingsButton label="Clear search" onClick={() => onFiltersChange({ ...filters, query: '' })} />}>
                  <SettingsEmpty title="No items match your search" description={`Nothing matched "${filters.query.trim()}".`} />
                </SettingsGroup>
              ) : (
                <LibraryFilesExplorer
                  groups={selection.fileGroups}
                  locationByKey={locationByKey}
                  scopeKey={filesScopeKey}
                  openingId={openingId}
                  onOpenInWorkspace={onOpen}
                />
              )}
            </div>
            {!isFilesTab && (
              filters.tab === 'overview' ? (
                <LibraryOverviewPanel
                  stats={selection.stats}
                  projects={selection.projectSummaries}
                  recentItems={selection.recentItems}
                  locationByKey={locationByKey}
                  openingId={openingId}
                  onSelectProject={repositoryId => onFiltersChange({ ...filters, repositoryId, tab: 'files' })}
                  onOpenItem={onOpen}
                />
              ) : activeTabItemCount === 0 ? (
                <SettingsGroup
                  action={hasQuery || hasStateFilter ? <SettingsButton label={hasQuery ? 'Clear search' : 'Show all'} onClick={() => onFiltersChange({ ...filters, query: '', state: 'all' })} /> : undefined}
                >
                  <SettingsEmpty
                    title={hasQuery ? 'No items match your search' : hasStateFilter ? `No ${activeState} ${filters.tab === 'generation' ? 'generations' : filters.tab === 'artifact' ? 'artifacts' : 'canvases'}` : filters.tab === 'generation' ? 'No generations found' : filters.tab === 'artifact' ? 'No artifacts found' : 'No canvases found'}
                    description={hasQuery ? `Nothing matched "${filters.query.trim()}".` : hasStateFilter ? 'Switch the filter back to All to see every item in this tab.' : filters.tab === 'generation' ? 'Generated images, videos, and audio from your projects appear here.' : filters.tab === 'artifact' ? 'Self-contained HTML artifacts generated beside chat appear here.' : 'Design canvases created or saved in your projects appear here.'}
                  />
                </SettingsGroup>
              ) : filters.tab === 'generation' ? (
                <LibraryGenerationGallery groups={selection.generationGroups} locationByKey={locationByKey}
                  openingId={openingId} onOpen={onOpen} />
              ) : (
                <div className="flex flex-col gap-5">
                  {activeTabGroups.map(group => (
                    <LibraryCollapsibleProjectGroup key={group.repositoryId} group={group} openingId={openingId} onOpen={onOpen} />
                  ))}
                </div>
              )
            )}
          </>
        )}
      </main>
    </div>
  );
}
