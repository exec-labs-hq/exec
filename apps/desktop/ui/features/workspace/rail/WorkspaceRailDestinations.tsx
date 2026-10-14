import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { FolderGlyph, RepoGlyph, ToolGlyph } from '../../../components/icons/index.js';
import type { WorkspaceRailTab } from './model.js';

interface WorkspaceRailDestinationsProps {
  activeTab: WorkspaceRailTab;
  onSelect: (tab: WorkspaceRailTab) => void;
}

/** Fixed destinations for one workspace right rail. */
export function WorkspaceRailDestinations({ activeTab, onSelect }: WorkspaceRailDestinationsProps): React.JSX.Element {
  return (
    <header className="flex items-center gap-1.5 px-3 py-2">
      <TabBtn id="all" label="All files" activeTab={activeTab} onSelect={onSelect} />
      <TabBtn id="changes" label="Changes" activeTab={activeTab} onSelect={onSelect} />
      <TabBtn id="sessions" label="Agent sessions" activeTab={activeTab} onSelect={onSelect} />
    </header>
  );
}

function tabIcon(id: WorkspaceRailTab) {
  if (id === 'all') return FolderGlyph;
  if (id === 'changes') return RepoGlyph;
  return ToolGlyph;
}

function TabBtn({ id, label, activeTab, onSelect }: {
  id: WorkspaceRailTab;
  label: string;
  activeTab: WorkspaceRailTab;
  onSelect: (tab: WorkspaceRailTab) => void;
}): React.JSX.Element {
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={label}
        onClick={() => onSelect(id)}
        className={'relative flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) ' + (activeTab === id ? 'bg-accent text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground')}
      >
        <Icon icon={tabIcon(id)} size="xsm" color="inherit" />
      </button>
    </Tooltip>
  );
}
