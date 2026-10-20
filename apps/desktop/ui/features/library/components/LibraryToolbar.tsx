import { Icon } from '@astryxdesign/core/Icon';
import { SearchGlyph, XGlyph } from '../../../components/icons/index.js';
import { SettingsSegmented } from '../../settings/public.js';
import type { LibraryStateCounts } from '../model/filter-items.js';
import type { LibraryFilters, LibraryLocation, LibraryStateFilter } from '../model/types.js';
import { LibraryProjectPicker } from './LibraryProjectPicker.js';

export function LibraryToolbar({
  locations,
  filters,
  stateCounts,
  onFiltersChange,
}: {
  locations: readonly LibraryLocation[];
  filters: LibraryFilters;
  stateCounts?: LibraryStateCounts;
  onFiltersChange: (next: LibraryFilters) => void;
}): React.JSX.Element {
  const placeholder =
    filters.tab === 'generation'
      ? 'Search generations by name, path, or project...'
      : filters.tab === 'artifact'
        ? 'Search artifacts by title, path, or project...'
        : filters.tab === 'canvas'
          ? 'Search canvases by title, path, or project...'
          : 'Search files by name, path, or project...';
  const showStateFilter = filters.tab === 'artifact' || filters.tab === 'canvas';
  const activeState: LibraryStateFilter = filters.state ?? 'all';

  return (
    <div className="flex flex-wrap items-center gap-2.5 sm:flex-nowrap">
      <LibraryProjectPicker
        locations={locations}
        repositoryId={filters.repositoryId}
        onChange={repositoryId => onFiltersChange({ ...filters, repositoryId })}
      />
      <div className="relative flex min-w-0 flex-1 items-center">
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
