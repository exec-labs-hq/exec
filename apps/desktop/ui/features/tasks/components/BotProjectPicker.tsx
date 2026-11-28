import { useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { CheckGlyph, ChevronDownGlyph, FolderGlyph, NewGlyph, SearchGlyph } from '../../../components/icons/index.js';
import { appearanceOf } from '../../../entities/harness/model/personal-appearance.js';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import { useFloatingPosition } from '../../conversations/public.js';
import { useBotCreation } from './BotCreationProvider.js';
import { usePersonalBotIdentity } from '../runtime/usePersonalBotIdentity.js';

interface Props {
  open: boolean;
  accountId: string | null;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  bots: readonly TaskSummary[];
  projects: readonly { id: string; name: string }[];
  selectedBotId: string | null;
  selectedProjectId: string | null;
  hasMoreBots: boolean;
  onLoadMoreBots: () => void;
  onChooseBot: (id: string) => void;
  onChooseProject: (id: string) => void;
  onCreating: () => void;
  agent: { harnessId: string; modelId: string | null } | null;
}
const MENU_WIDTH = 224;
const MENU_MAX_HEIGHT = 216;
const optionClass = 'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring';

/** Projects and personal bots share one prompt destination control, independent of Voice. */
export function BotProjectPicker(props: Props): React.JSX.Element {
  const [search, setSearch] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const { floatingRef, placement, alignRight, maxHeight } = useFloatingPosition({
    enabled: props.open,
    menuWidth: MENU_WIDTH,
    maxAllowedHeight: MENU_MAX_HEIGHT,
  });
  const positionClass = placement === 'bottom' ? 'top-full mt-1.5' : 'bottom-full mb-1.5';
  const createBot = useBotCreation();
  const personalBots = props.bots.filter(item => item.purpose === 'personal');
  const listed = personalBots.find(item => item.conversationId === props.selectedBotId);
  const resolved = usePersonalBotIdentity(!listed && props.selectedBotId ? props.accountId : null, props.selectedBotId ?? '', undefined);
  const bot = listed ?? resolved.binding?.identity;
  const project = props.projects.find(item => item.id === props.selectedProjectId);
  const title = bot?.title ?? (props.selectedBotId ? resolved.failed ? 'Unavailable bot' : 'Loading bot' : project?.name ?? 'Choose destination');
  const query = search.trim().toLocaleLowerCase();
  const bots = (bot && !listed ? [bot, ...personalBots] : personalBots).filter(item => item.title.toLocaleLowerCase().includes(query));
  const projects = props.projects.filter(item => item.name.toLocaleLowerCase().includes(query));
  const close = () => { props.onOpenChange(false); setSearch(''); };
  return (
    <div className="relative min-w-0 shrink">
      <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={props.open} aria-label={`Prompt destination: ${title}`} title={title}
        onClick={() => props.onOpenChange(!props.open)}
        className="flex h-6 min-w-0 max-w-48 items-center gap-1.5 rounded-sm px-1.5 type-caption text-muted-foreground outline-none interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        {bot ? <BotAvatar preset={appearanceOf(bot)} size="xs" /> : <Icon icon={FolderGlyph} size="xsm" color="inherit" />}
        {!props.compact && <span className="min-w-0 truncate">{title}</span>}
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
      </button>
      {props.open && <div ref={floatingRef} role="dialog" aria-label="Choose prompt destination"
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); trigger.current?.focus(); } }}
        style={{ width: MENU_WIDTH, maxHeight: maxHeight ?? MENU_MAX_HEIGHT }}
        className={`absolute ${positionClass} ${alignRight ? 'right-0' : 'left-0'} z-40 flex max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-card border border-border-strong bg-popover shadow-floating`}>
        <div className="shrink-0 p-1.5 pb-1"><label className="flex h-7 items-center gap-2 rounded-sm bg-muted px-2 text-muted-foreground">
          <Icon icon={SearchGlyph} size="xsm" color="inherit" />
          <input aria-label="Find a bot or project" placeholder="Find a bot or project" value={search}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); } }}
            onChange={event => setSearch(event.target.value)} className="min-w-0 flex-1 bg-transparent type-caption text-foreground outline-none placeholder:text-muted-foreground" />
        </label></div>
        <div className="quiet-scrollbar min-h-0 overflow-y-auto overscroll-contain px-1 pb-1">
          <p className="px-2 pb-0.5 pt-1 type-hint normal-case tracking-normal text-muted-foreground">Bots</p>
          {bots.map(item => <button key={item.conversationId} type="button" title={item.title} aria-current={props.selectedBotId === item.conversationId ? 'true' : undefined}
            className={optionClass} onClick={() => { props.onChooseBot(item.conversationId); close(); }}>
            <BotAvatar preset={appearanceOf(item)} size="xs" seed={item.conversationId} /><span className="min-w-0 flex-1 truncate">{item.title}</span>
            {props.selectedBotId === item.conversationId && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
          </button>)}
          {!bots.length && <p className="px-2 py-2 type-caption text-muted-foreground">No matching bots.</p>}
          {props.hasMoreBots && <button type="button" className={optionClass} onClick={props.onLoadMoreBots}>Load more bots</button>}
          <p className="px-2 pb-0.5 pt-1 type-hint normal-case tracking-normal text-muted-foreground">Projects</p>
          {projects.map(item => <button key={item.id} type="button" title={item.name} aria-current={props.selectedProjectId === item.id ? 'true' : undefined}
            className={optionClass} onClick={() => { props.onChooseProject(item.id); close(); }}>
            <Icon icon={FolderGlyph} size="xsm" color="secondary" /><span className="min-w-0 flex-1 truncate">{item.name}</span>
            {props.selectedProjectId === item.id && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
          </button>)}
          {!projects.length && <p className="px-2 py-2 type-caption text-muted-foreground">No matching projects.</p>}
        </div>
        {createBot && <div className="shrink-0 border-t border-border p-1"><button type="button" className={optionClass}
          onClick={() => { props.onCreating(); close(); createBot('composer', { agent: props.agent }); }}>
          <Icon icon={NewGlyph} size="xsm" color="inherit" /><span>Create bot</span>
        </button></div>}
      </div>}
    </div>
  );
}
