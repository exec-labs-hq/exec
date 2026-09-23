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
}): React.JSX.Element | null {
  if (loopsCount === 0) return null;
  return (
    <div className="mb-2.5 mt-4 flex items-center justify-end gap-2.5">
      <SearchField label="Search loops" placeholder="Search loops" value={query} onChange={onQueryChange} className="w-[260px]" />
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
    </div>
  );
}
