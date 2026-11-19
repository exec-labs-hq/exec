import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { NewGlyph } from '../../../components/icons/index.js';
import { appearanceOf } from '../../../entities/harness/model/personal-appearance.js';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import { botLabel } from './model/bot-rows.js';
import { ACTION_ROW_COLLAPSED } from './model.js';

/**
 * Collapsed sidebar rail of personal bots. It scrolls on its own, pages through the loaded summaries'
 * cursor, and keeps New bot pinned below, so Voice and Settings stay reachable in a short window.
 * Opening a bot never expands the rail.
 */
export function SidebarCollapsedBotsRail({
  bots,
  activeId,
  hasMore,
  onOpen,
  onLoadMore,
  onNewBot,
}: {
  bots: readonly TaskSummary[];
  activeId: string | null;
  hasMore: boolean;
  onOpen: (conversationId: string) => void;
  onLoadMore?: () => void;
  onNewBot: () => void;
}): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 border-t border-border pt-2">
      <nav aria-label="Bots"
        className="-mx-2 flex min-h-10 flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden px-2 overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onKeyDown={event => {
          if (event.altKey || event.metaKey || event.ctrlKey) return;
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
          const current = buttons.indexOf(event.target as HTMLButtonElement);
          if (current < 0) return;
          const index = event.key === 'ArrowDown' ? Math.min(current + 1, buttons.length - 1)
            : event.key === 'ArrowUp' ? Math.max(current - 1, 0)
              : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
          if (index < 0) return;
          event.preventDefault();
          buttons[index]?.focus();
        }}>
        {bots.map((bot) => {
          const active = bot.conversationId === activeId;
          const label = botLabel(bot);
          return (
            <Tooltip key={bot.conversationId} content={label} placement="end" hasHoverIndication={false}>
              <button
                type="button"
                aria-label={label}
                aria-current={active ? 'true' : undefined}
                data-active={active ? 'true' : undefined}
                className={`${ACTION_ROW_COLLAPSED} ${active ? 'bg-accent' : ''}`}
                onClick={() => onOpen(bot.conversationId)}
              >
                {active && <span aria-hidden className="absolute -left-2 h-4 w-0.5 rounded-sm bg-foreground" />}
                <BotAvatar preset={appearanceOf(bot)} size="md" />
                {bot.state === 'needs_attention' && (
                  <span aria-hidden data-attention="true" className="absolute right-0.5 top-0.5 size-2 rounded-full border border-sidebar bg-warning" />
                )}
              </button>
            </Tooltip>
          );
        })}
        {hasMore && onLoadMore && (
          <Tooltip content="Load more bots" placement="end" hasHoverIndication={false}>
            <button type="button" aria-label="Load more bots" className={ACTION_ROW_COLLAPSED} onClick={onLoadMore}>
              <span aria-hidden className="type-caption font-medium">...</span>
            </button>
          </Tooltip>
        )}
      </nav>
      <Tooltip content="New bot" placement="end" hasHoverIndication={false}>
        <button type="button" aria-label="New bot" className={`${ACTION_ROW_COLLAPSED} shrink-0`} onClick={onNewBot}>
          <Icon icon={NewGlyph} size="sm" color="inherit" />
        </button>
      </Tooltip>
    </div>
  );
}
