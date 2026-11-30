import { useId } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { HarnessIcon, harnessIdForDisplayName } from '../../agents/public.js';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { EditGlyph, TaskConversationGlyph } from '../../../components/icons/index.js';
import { appearanceOf } from '../../../entities/harness/model/personal-appearance.js';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import { botActivityStamp, botStateLabel } from './model/bot-rows.js';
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
  const indicator = task.state === 'needs_attention' ? 'needs_you' : task.state === 'idle' ? null : 'working';
  const stamp = botActivityStamp(task.updatedAt);
  const harnessId = harnessIdForDisplayName(task.harnessDisplayName);
  // The title names the row; the date and state describe it, so a name lookup stays the plain title.
  const ids = useId();
  const titleId = `${ids}-title`;
  const detailId = `${ids}-detail`;
  const stateId = `${ids}-state`;
  return (
    <div className={'group/task relative mb-0.5 flex w-full items-center rounded-sm ' + (active ? 'bg-accent' : 'interactive-surface')}>
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        aria-labelledby={titleId}
        aria-describedby={task.state !== 'idle' ? `${detailId} ${stateId}` : detailId}
        onClick={() => onOpen(task.conversationId)}
        className={
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2 pl-2.5 pr-14 text-left transition-colors duration-(--duration-fast) ' +
          (active ? 'text-foreground' : 'text-muted-foreground group-hover/task:text-foreground')
        }
      >
        {personal
          ? <BotAvatar preset={appearanceOf(task)} size="md" seed={task.conversationId} />
          : <Icon icon={TaskConversationGlyph} size="xsm" color="inherit" />}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span id={titleId} className="min-w-0 flex-1 truncate text-[13px] font-medium leading-4">{task.title}</span>
          </span>
          <span id={detailId} className="truncate text-[11.5px] leading-4 tabular-nums text-muted-foreground">{stamp}</span>
        </span>
        {task.state !== 'idle' ? <span id={stateId} className="sr-only">{state}</span> : null}
      </button>
      <div className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center opacity-0 transition-opacity duration-(--duration-fast) group-hover/task:pointer-events-auto group-hover/task:opacity-100 group-focus-within/task:pointer-events-auto group-focus-within/task:opacity-100">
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
      {/* One right rail: a status sits at the top and the agent below it; with no status the agent is centered.
          Hover or focus swaps the whole rail for the row's actions. */}
      <div
        className={`pointer-events-none absolute inset-y-0 right-2 ml-auto flex w-5 flex-col items-center py-1.5 group-hover/task:hidden group-focus-within/task:hidden ${indicator ? 'justify-between' : 'justify-center'}`}
      >
        {indicator && (
          <span className="pointer-events-auto flex size-5 items-center justify-center">
            <SidebarStatusIcon focusable={false} status={{ state: indicator, label: state, detail: '' }} />
          </span>
        )}
        {harnessId && (
          <span aria-hidden="true" className="flex size-5 items-center justify-center">
            <HarnessIcon harnessId={harnessId} label="" size="sm" />
          </span>
        )}
      </div>
    </div>
  );
}
