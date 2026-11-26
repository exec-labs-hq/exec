import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { FolderGlyph, RepoGlyph, ToolGlyph } from '../../../components/icons/index.js';
import type { WorkspaceRailTab } from './model.js';

interface WorkspaceRailDestinationsProps {
  activeTab: WorkspaceRailTab;
  onSelect: (tab: WorkspaceRailTab) => void;
  /** Pinned to the header's trailing edge. */
  trailing?: React.ReactNode;
}

/** Fixed destinations for one workspace right rail. */
export function WorkspaceRailDestinations({ activeTab, onSelect, trailing }: WorkspaceRailDestinationsProps): React.JSX.Element {
  return (
    <header className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border px-3">
      <TabBtn id="all" label="All files" activeTab={activeTab} onSelect={onSelect} />
      <TabBtn id="changes" label="Changes" activeTab={activeTab} onSelect={onSelect} />
      <TabBtn id="sessions" label="Agent sessions" activeTab={activeTab} onSelect={onSelect} />
      {trailing !== undefined && <div className="ml-auto flex items-center">{trailing}</div>}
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
