import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { FolderGlyph, TasksGlyph } from '../../../components/icons/index.js';
import { ACTION_ROW_COLLAPSED, type SidebarPanels } from './model.js';

/** Which panel the full sidebar should show once it is expanded. */
const PANELS_FOR: Record<'projects' | 'tasks', SidebarPanels> = {
  projects: { repositoriesCollapsed: false, tasksCollapsed: true },
  tasks: { repositoriesCollapsed: true, tasksCollapsed: false },
};

/**
 * Projects entry of the collapsed rail, plus an Earlier tasks entry while legacy rows exist. Both lists
 * are unbounded, so instead of a second surface they expand the full sidebar on that panel.
 */
export function SidebarCollapsedPanelActions({
  active,
  onExpand,
  setPanels,
  showEarlierTasks = false,
}: {
  /** The panel whose content is currently on screen, highlighted like the other rail actions. */
  active: keyof typeof PANELS_FOR | null;
  onExpand: () => void;
  setPanels: (panels: SidebarPanels) => void;
  /** Legacy non-personal rows are only reachable by expanding, so the entry shows only while they exist. */
  showEarlierTasks?: boolean;
}): React.JSX.Element {
  const open = (panel: keyof typeof PANELS_FOR): void => {
    setPanels(PANELS_FOR[panel]);
    onExpand();
  };
  return (
    <div className="flex flex-col gap-0.5 border-t border-border pt-2">
      <Tooltip content="Projects" placement="end" hasHoverIndication={false}>
        <button type="button" className={`${ACTION_ROW_COLLAPSED} ${active === 'projects' ? 'bg-accent text-foreground' : ''}`} aria-label="Projects" onClick={() => open('projects')}>
          <Icon icon={FolderGlyph} size="sm" color="inherit" />
        </button>
      </Tooltip>
      {showEarlierTasks && (
        <Tooltip content="Earlier tasks" placement="end" hasHoverIndication={false}>
          <button type="button" className={`${ACTION_ROW_COLLAPSED} ${active === 'tasks' ? 'bg-accent text-foreground' : ''}`} aria-label="Earlier tasks" onClick={() => open('tasks')}>
            <Icon icon={TasksGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}
