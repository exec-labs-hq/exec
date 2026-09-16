import { Selector } from '@astryxdesign/core/Selector';

import { Toolbar } from './LoopSurfaceLayout.js';
import { Pill, PillGroup, SearchField } from './LoopSurfaceControls.js';

export function LoopsIndexToolbar({
  allCount,
  loopsCount,
  projectId,
  projects,
  query,
  scope,
  onQueryChange,
  onScopeChange,
  onSelectProject,
}: {
  allCount: number;
  loopsCount: number;
  projectId: string | null;
  projects: Array<{ value: string; label: string }>;
  query: string;
  scope: 'mine' | 'team';
  onQueryChange: (query: string) => void;
  onScopeChange: (scope: 'mine' | 'team') => void;
  onSelectProject: (projectId: string | null) => void;
}): React.JSX.Element {
  return (
    <Toolbar>
      <PillGroup label="Loop scope">
        <Pill label="Mine" count={allCount} selected={scope === 'mine'} onSelect={() => onScopeChange('mine')} />
        <Pill label="Team" selected={scope === 'team'} onSelect={() => onScopeChange('team')} />
      </PillGroup>
      <div className="ml-auto flex items-center gap-2">
        {scope === 'mine' && loopsCount > 0 && (
          <>
            <SearchField label="Search Loops" placeholder="Search" value={query} onChange={onQueryChange} />
            {projects.length > 1 && (
              <div className="quiet-selector w-[160px]">
                <Selector
                  label="Filter by Project"
                  isLabelHidden
                  size="sm"
                  value={projectId ?? 'all'}
                  onChange={(value) => onSelectProject(value === 'all' ? null : value)}
                  options={[{ value: 'all', label: 'All Projects' }, ...projects]}
                />
              </div>
            )}
          </>
        )}
      </div>
    </Toolbar>
  );
}
