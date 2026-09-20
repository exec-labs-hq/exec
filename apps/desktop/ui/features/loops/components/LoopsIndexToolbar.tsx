import { Selector } from '@astryxdesign/core/Selector';

import { Toolbar } from './LoopSurfaceLayout.js';
import { SearchField } from './LoopSurfaceControls.js';

export function LoopsIndexToolbar({
  loopsCount,
  projectId,
  projects,
  query,
  onQueryChange,
  onSelectProject,
}: {
  loopsCount: number;
  projectId: string | null;
  projects: Array<{ value: string; label: string }>;
  query: string;
  onQueryChange: (query: string) => void;
  onSelectProject: (projectId: string | null) => void;
}): React.JSX.Element {
  return (
    <Toolbar>
      <div className="ml-auto flex items-center gap-2">
        {loopsCount > 0 && <>
          <SearchField label="Search schedules" placeholder="Search" value={query} onChange={onQueryChange} />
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
        </>}
      </div>
    </Toolbar>
  );
}
