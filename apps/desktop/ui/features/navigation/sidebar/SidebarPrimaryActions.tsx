import { Icon } from '@astryxdesign/core/Icon';
import { Library, SquareKanban } from 'lucide-react';
import {
  HomeGlyph,
  LoopGlyph,
  MemoryGlyph,
  SearchRowGlyph,
  VoiceModeGlyph,
} from '../../../components/icons/index.js';
import { RailButton } from '../../../components/layout/RailButton.js';
import { isLoopsRoute } from '../../loops/public.js';
import { isPlansRoute } from '../../plans/public.js';

export { RailButton } from '../../../components/layout/RailButton.js';

function RailCount({ count, noun }: { count: number; noun: string }): React.JSX.Element {
  return (
    <span
      className="ml-auto rounded-pill bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
      aria-live="polite"
      aria-label={`${count} ${count === 1 ? `${noun} needs` : `${noun}s need`} attention`}
    >
      {count}
    </span>
  );
}

/** The fixed destination actions at the top of the Console rail. */
export function SidebarPrimaryActions({
  activePage,
  attentionCount,
  collapsed = false,
  memoryAttentionCount = 0,
  onNavigate,
  onOpenSearch,
  searchOpen,
}: {
  activePage: string;
  attentionCount: number;
  collapsed?: boolean;
  memoryAttentionCount?: number;
  onNavigate: (target: string) => void;
  onOpenSearch: () => void;
  searchOpen: boolean;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5">
      <RailButton
        active={activePage === 'home'}
        collapsed={collapsed}
        icon={<Icon icon={HomeGlyph} size="sm" color="inherit" />}
        label="Home"
        onClick={() => onNavigate('new')}
      />
      <RailButton
        active={searchOpen}
        collapsed={collapsed}
        icon={<Icon icon={SearchRowGlyph} size="sm" color="inherit" />}
        label="Search"
        onClick={onOpenSearch}
        popup={{ expanded: searchOpen }}
      />
      <RailButton
        active={activePage === 'voice-history'}
        collapsed={collapsed}
        icon={<Icon icon={VoiceModeGlyph} size="xsm" color="inherit" />}
        isPage
        label="Voice history"
        onClick={() => onNavigate('voice-history')}
      />
      <RailButton
        active={activePage === 'library'}
        collapsed={collapsed}
        icon={<Library className="size-4" />}
        label="Library"
        onClick={() => onNavigate('library')}
      />
      <RailButton
        active={activePage === 'memory' || activePage.startsWith('memory:')}
        badge={memoryAttentionCount > 0 ? (
          <span
            className="ml-auto rounded-pill bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
            aria-live="polite"
            aria-label={`${memoryAttentionCount} memory proposals need review`}
          >
            {memoryAttentionCount}
          </span>
        ) : null}
        collapsed={collapsed}
        hasAttention={memoryAttentionCount > 0}
        icon={<Icon icon={MemoryGlyph} size="sm" color="inherit" />}
        label="Memory"
        onClick={() => onNavigate('memory')}
      />
      <RailButton
        active={isPlansRoute(activePage)}
        collapsed={collapsed}
        icon={<SquareKanban className="size-4" />}
        label="Plans"
        onClick={() => onNavigate('plans')}
      />
      <RailButton
        active={isLoopsRoute(activePage)}
        badge={attentionCount > 0 ? <RailCount count={attentionCount} noun="Run" /> : null}
        collapsed={collapsed}
        hasAttention={attentionCount > 0}
        icon={<Icon icon={LoopGlyph} size="sm" color="inherit" />}
        label="Loops"
        onClick={() => onNavigate('loops')}
      />
    </div>
  );
}
