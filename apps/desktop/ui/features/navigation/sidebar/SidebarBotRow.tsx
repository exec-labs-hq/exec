import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { EditGlyph, TaskConversationGlyph } from '../../../components/icons/index.js';
import { appearanceOf } from '../../../entities/harness/model/personal-appearance.js';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import { botStateLabel } from './model/bot-rows.js';
import { SidebarStatusIcon } from './SidebarStatusIcon.js';

/**
 * One row of the expanded list. A personal bot wears its avatar and can be edited; a legacy row keeps
 * the generic chat icon and has no edit entry. A bot blinks and follows the pointer through CSS and
 * the Console's one shared gaze listener, so rows still own no timers or listeners.
 */
export function SidebarBotRow({
  task,
  active,
  onOpen,
  onEdit,
  children,
}: {
  task: TaskSummary;
  active: boolean;
  onOpen: (conversationId: string) => void;
  /** Absent hides editing, as it does for every legacy row. */
  onEdit?: (conversationId: string) => void;
  /** The row's archive control. */
  children?: React.ReactNode;
}): React.JSX.Element {
  const personal = task.purpose === 'personal';
  const state = botStateLabel(task.state);
  return (
    <div className={'group/task flex w-full items-center rounded-sm ' + (active ? 'bg-accent' : 'interactive-surface')}>
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        onClick={() => onOpen(task.conversationId)}
        className={
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 py-1.5 text-left text-[12.5px] transition-colors duration-(--duration-fast) ' +
          (active ? 'text-foreground' : 'text-muted-foreground group-hover/task:text-foreground')
        }
      >
        {personal
          ? <BotAvatar preset={appearanceOf(task)} size="sm" seed={task.conversationId} />
          : <Icon icon={TaskConversationGlyph} size="xsm" color="inherit" />}
        <span className="min-w-0 flex-1 truncate">{task.title}</span>
        {task.state !== 'idle'
          ? <span className="sr-only">{state}</span>
          : null}
      </button>
      <div className={`shrink-0 items-center ${active ? 'flex' : 'hidden group-hover/task:flex group-focus-within/task:flex'}`}>
      {personal && onEdit && (
        <div>
          <Tooltip content="Edit bot" hasHoverIndication={false}>
            <button
              type="button"
              aria-label={`Edit ${task.title}`}
              onClick={() => onEdit(task.conversationId)}
              className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon icon={EditGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      )}
      {children}
      </div>
      {task.state === 'needs_attention' && (
        <div className="ml-auto flex shrink-0 justify-end pr-1.5">
          <SidebarStatusIcon status={{ state: 'needs_you', label: state, detail: '' }} />
        </div>
      )}
    </div>
  );
}
