import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { FolderGlyph, RepoGlyph, ToolGlyph, WorkGlyph } from '../../../components/icons/index.js';
import { workspaceReviewCommentCountLabel, type WorkspaceRailTab } from './model.js';

interface WorkspaceRailDestinationsProps {
  activeTab: WorkspaceRailTab;
  hasRepository: boolean;
  reviewCommentCount: number;
  onSelect: (tab: WorkspaceRailTab) => void;
}

/** Fixed destinations for one workspace right rail. */
export function WorkspaceRailDestinations({ activeTab, hasRepository, reviewCommentCount, onSelect }: WorkspaceRailDestinationsProps): React.JSX.Element {
  return (
    <header className="flex items-center gap-1.5 px-3 py-2">
      <TabBtn id="all" label="All files" activeTab={activeTab} onSelect={onSelect} />
      <TabBtn id="changes" label="Changes" badge={reviewCommentCount} activeTab={activeTab} onSelect={onSelect} />
      <TabBtn id="sessions" label="Agent sessions" activeTab={activeTab} onSelect={onSelect} />
      {hasRepository && <TabBtn id="plan" label="Plan" activeTab={activeTab} onSelect={onSelect} />}
    </header>
  );
}

function tabIcon(id: WorkspaceRailTab) {
  if (id === 'all') return FolderGlyph;
  if (id === 'changes') return RepoGlyph;
  if (id === 'plan') return WorkGlyph;
  return ToolGlyph;
}

function TabBtn({ id, label, badge = 0, activeTab, onSelect }: {
  id: WorkspaceRailTab;
  label: string;
  badge?: number;
  activeTab: WorkspaceRailTab;
  onSelect: (tab: WorkspaceRailTab) => void;
}): React.JSX.Element {
  const labelWithCount = badge > 0 ? `${label}, ${workspaceReviewCommentCountLabel(badge)}` : label;
  return (
    <Tooltip content={badge > 0 ? workspaceReviewCommentCountLabel(badge) : label} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={labelWithCount}
        onClick={() => onSelect(id)}
        className={'relative flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) ' + (activeTab === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
      >
        <Icon icon={tabIcon(id)} size="xsm" color="inherit" />
        {badge > 0 && <span aria-hidden="true" className="absolute right-1 top-1 h-1.5 w-1.5 rounded-pill bg-primary" />}
      </button>
    </Tooltip>
  );
}
