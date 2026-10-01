import { SettingsSegmented } from '../../settings/public.js';
import type { MemoryListCounts, MemoryListStatus } from '../model/types.js';

export interface MemoryStatusFilterProps {
  value: MemoryListStatus;
  counts?: MemoryListCounts | null;
  onChange: (status: MemoryListStatus) => void;
}

export function MemoryStatusFilter({
  value,
  counts,
  onChange,
}: MemoryStatusFilterProps): React.JSX.Element {
  return (
    <div className="inline-flex max-w-full">
      <SettingsSegmented
        value={value}
        options={[
          { value: 'active', label: `Active${counts ? ` ${counts.active}` : ''}` },
          { value: 'archived', label: `Archived${counts ? ` ${counts.archived}` : ''}` },
          { value: 'all', label: `All${counts ? ` ${counts.all}` : ''}` },
        ]}
        onChange={onChange}
        ariaLabel="Memory status"
      />
    </div>
  );
}
