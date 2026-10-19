import type { ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { SearchGlyph, XGlyph } from '../../../components/icons/index.js';
import { AgentFilter } from './AgentFilter.js';

export interface TrajectoryListToolbarProps {
  projectSelector?: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  agentFilter: string;
  onAgentFilterChange: (agent: string) => void;
}

export function TrajectoryListToolbar({
  projectSelector,
  query,
  onQueryChange,
  agentFilter,
  onAgentFilterChange,
}: TrajectoryListToolbarProps): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2.5 sm:flex-nowrap">
      {projectSelector}
      <div className="relative flex min-w-0 flex-1 items-center">
        <span className="pointer-events-none absolute left-3 text-muted-foreground">
          <Icon icon={SearchGlyph} size="xsm" color="inherit" />
        </span>
        <input
          type="search"
          aria-label="Search trajectories"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Search session titles, errors, or commands..."
          spellCheck={false}
          className="h-9 w-full appearance-none rounded-sm border border-border bg-card pl-9 pr-8 [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        {query && (
          <button
            type="button"
            onClick={() => onQueryChange('')}
            aria-label="Clear search"
            className="absolute right-2 rounded-sm p-1 text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>
        )}
      </div>
      <AgentFilter value={agentFilter} onChange={onAgentFilterChange} />
    </div>
  );
}
