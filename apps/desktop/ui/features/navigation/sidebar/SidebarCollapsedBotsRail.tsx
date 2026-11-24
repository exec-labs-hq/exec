import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { NewGlyph, VoiceModeGlyph } from '../../../components/icons/index.js';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import { ACTION_ROW_COLLAPSED } from './model.js';

/**
 * Collapsed sidebar entry for personal bots. The list is unbounded, so the rail shows one shared
 * Baymax mark, the same one as the Voice buttons and never a specific bot's, and expands the full
 * sidebar, where bots can be browsed and paged. It is highlighted while a bot is open and flags any
 * bot that needs attention. New bot stays one click away, and the bots entry is omitted where the
 * sidebar cannot expand.
 */
export function SidebarCollapsedBotsRail({
  bots,
  active,
  onExpand,
  onNewBot,
}: {
  bots: readonly TaskSummary[];
  active: boolean;
  onExpand?: () => void;
  onNewBot: () => void;
}): React.JSX.Element {
  const needsAttention = bots.some((bot) => bot.state === 'needs_attention');
  const label = needsAttention ? 'Bots, needs attention' : 'Bots';
  return (
    <div className="flex flex-col gap-0.5 border-t border-border pt-2">
      {onExpand && (
        <Tooltip content={label} placement="end" hasHoverIndication={false}>
          <button
            type="button"
            aria-label={label}
            aria-current={active ? 'true' : undefined}
            data-active={active ? 'true' : undefined}
            className={`${ACTION_ROW_COLLAPSED} ${active ? 'bg-accent text-foreground' : ''}`}
            onClick={onExpand}
          >
            <Icon icon={VoiceModeGlyph} size="sm" color="inherit" />
            {needsAttention && (
              <span aria-hidden data-attention="true" className="absolute right-0.5 top-0.5 size-2 rounded-full border border-sidebar bg-warning" />
            )}
          </button>
        </Tooltip>
      )}
      <Tooltip content="New bot" placement="end" hasHoverIndication={false}>
        <button type="button" aria-label="New bot" className={ACTION_ROW_COLLAPSED} onClick={onNewBot}>
          <Icon icon={NewGlyph} size="sm" color="inherit" />
        </button>
      </Tooltip>
    </div>
  );
}
