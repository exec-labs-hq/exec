import { Icon } from '@astryxdesign/core/Icon';
import { SearchGlyph, XGlyph } from '../../../components/icons/index.js';
import { SettingsSegmented } from '../../settings/public.js';
import type { LibraryMediaCounts, LibraryStateCounts } from '../model/filter-items.js';
import type { LibraryFilters, LibraryLocation, LibraryMediaFilter, LibraryStateFilter } from '../model/types.js';
import { LibraryProjectPicker } from './LibraryProjectPicker.js';

const MEDIA_OPTIONS: readonly { value: Exclude<LibraryMediaFilter, 'all'>; label: string }[] = [
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Video' },
  { value: 'audio', label: 'Audio' },
];

export function LibraryToolbar({
  locations,
  filters,
  stateCounts,
  mediaCounts,
  onFiltersChange,
}: {
  locations: readonly LibraryLocation[];
  filters: LibraryFilters;
  stateCounts?: LibraryStateCounts;
  mediaCounts?: LibraryMediaCounts;
  onFiltersChange: (next: LibraryFilters) => void;
}): React.JSX.Element {
  const placeholder =
    filters.tab === 'generation'
      ? 'Search generations by canvas, file name, or project...'
      : filters.tab === 'artifact'
        ? 'Search artifacts by title, path, or project...'
        : filters.tab === 'canvas'
          ? 'Search canvases by title, path, or project...'
          : 'Search files by name, path, or project...';
  const showStateFilter = filters.tab === 'artifact' || filters.tab === 'canvas';
  const activeState: LibraryStateFilter = filters.state ?? 'all';
  const activeMedia: LibraryMediaFilter = filters.media ?? 'all';
  // Only the kinds that exist are offered, and a filter between one kind and itself is not shown.
  const mediaOptions = MEDIA_OPTIONS.filter(option => (mediaCounts?.[option.value] ?? 0) > 0 || option.value === activeMedia);
  const showMediaFilter = filters.tab === 'generation' && mediaCounts !== undefined && mediaOptions.length > 1;

  return (
    <div className="flex flex-wrap items-center gap-2.5">
      <LibraryProjectPicker
        locations={locations}
        repositoryId={filters.repositoryId}
        onChange={repositoryId => onFiltersChange({ ...filters, repositoryId })}
      />
      <div className="relative flex min-w-48 flex-1 items-center">
        <span className="pointer-events-none absolute left-2.5 text-muted-foreground">
          <Icon icon={SearchGlyph} size="xsm" color="inherit" />
        </span>
        <input
          type="search"
          aria-label="Search Library"
          value={filters.query}
          onChange={event => onFiltersChange({ ...filters, query: event.target.value })}
          placeholder={placeholder}
          spellCheck={false}
          className="h-7 w-full appearance-none rounded-sm border border-border bg-card pl-8 pr-7 [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        {filters.query && (
          <button
            type="button"
            aria-label="Clear search query"
            onClick={() => onFiltersChange({ ...filters, query: '' })}
            className="absolute right-1.5 rounded-sm p-0.5 text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>
        )}
      </div>
      {showMediaFilter && mediaCounts && (
        <div className="inline-flex shrink-0">
          <SettingsSegmented
            value={activeMedia}
            options={[
              { value: 'all', label: `All ${mediaCounts.all}` },
              ...mediaOptions.map(option => ({ value: option.value, label: `${option.label} ${mediaCounts[option.value]}` })),
            ]}
            onChange={media => onFiltersChange({ ...filters, media })}
            ariaLabel="Filter by media type"
          />
        </div>
      )}
      {showStateFilter && (
        <div className="inline-flex shrink-0">
          <SettingsSegmented
            value={activeState}
            options={[
              { value: 'all', label: `All${stateCounts ? ` ${stateCounts.all}` : ''}` },
              { value: 'saved', label: `Saved${stateCounts ? ` ${stateCounts.saved}` : ''}` },
              { value: 'draft', label: `Drafts${stateCounts ? ` ${stateCounts.draft}` : ''}` },
            ]}
            onChange={state => onFiltersChange({ ...filters, state })}
            ariaLabel="Filter by state"
          />
        </div>
      )}
    </div>
  );
}
