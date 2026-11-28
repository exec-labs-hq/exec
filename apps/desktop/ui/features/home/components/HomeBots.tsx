import { Icon } from '@astryxdesign/core/Icon';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { NewGlyph } from '../../../components/icons/index.js';
import { appearanceOf } from '../../../entities/harness/model/personal-appearance.js';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import { SectionHeading } from '../../loops/public.js';
import { homeBotDetail, homeBots } from '../model/home-bots.js';
import { HomeBotsEmpty } from './HomeBotsEmpty.js';
import './HomeBots.css';

export interface HomeBotsProps {
  tasks: readonly TaskSummary[];
  /** False until the first list has arrived, so first-run never flashes before real bots. */
  loaded: boolean;
  onOpen: (conversationId: string) => void;
  onCreate?: () => void;
}

/** The person's most recent bots as a two-column list, or an invitation to make the first one. */
export function HomeBots({ tasks, loaded, onOpen, onCreate }: HomeBotsProps): React.JSX.Element | null {
  const bots = homeBots(tasks);
  if (bots.length === 0) return loaded ? <HomeBotsEmpty onCreate={onCreate} /> : null;
  return (
    <section className="mt-9" aria-label="Your bots">
      <SectionHeading title="Your bots">
        {onCreate && (
          <button
            type="button"
            onClick={onCreate}
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-compact-control border border-border bg-card/60 pl-2 pr-2.5 text-[12px] font-medium text-muted-foreground shadow-inset-hairline outline-none transition-colors duration-(--duration-fast) ease-standard hover:border-border-strong hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
            New bot
          </button>
        )}
      </SectionHeading>
      <ul className="m-0 grid list-none grid-cols-1 gap-x-3 gap-y-0.5 p-0 sm:grid-cols-2">
        {bots.map((bot, index) => {
          const detail = homeBotDetail(bot);
          const live = bot.state !== 'idle';
          return (
            <li key={bot.conversationId} className="home-bot-row min-w-0" style={{ '--row-index': index } as React.CSSProperties}>
              <button
                type="button"
                onClick={() => onOpen(bot.conversationId)}
                className="group flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-compact-control px-2 py-1.5 text-left outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <span className="flex shrink-0 transition-transform duration-(--duration-medium) ease-standard group-hover:scale-110">
                  <BotAvatar preset={appearanceOf(bot)} size="md" seed={bot.conversationId} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium leading-[18px] text-foreground/90 group-hover:text-foreground">{bot.title}</span>
                  <span className={`block truncate text-[11px] leading-4 ${live ? 'text-foreground/80' : 'text-muted-foreground'}`}>{detail}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
