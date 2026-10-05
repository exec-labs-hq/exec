import { Icon } from '@astryxdesign/core/Icon';
import { SquareKanban } from 'lucide-react';
import { isLoopsRoute } from '../../loops/public.js';
import { isPlansRoute } from '../../plans/public.js';
import {
  LoopGlyph,
  MemoryGlyph,
  NewGlyph,
  SearchRowGlyph,
} from '../../../components/icons/index.js';
import { ACTION_ROW } from './model.js';

function isMemoryRoute(page: string): boolean {
  return page === 'memory' || page.startsWith('memory:');
}

function RailCount({ count, noun }: { count: number; noun: string }): React.JSX.Element {
  return (
    <span
      className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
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
  memoryAttentionCount = 0,
  onNavigate,
  onOpenSearch,
  searchOpen,
}: {
  activePage: string;
  attentionCount: number;
  memoryAttentionCount?: number;
  onNavigate: (target: string) => void;
  onOpenSearch: () => void;
  searchOpen: boolean;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5">
      <button className={`${ACTION_ROW} ${activePage === 'home' ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('new')}>
        <Icon icon={NewGlyph} size="sm" color="inherit" />
        New
      </button>
      <button
        className={`${ACTION_ROW} ${searchOpen ? 'bg-accent text-foreground' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={searchOpen}
        onClick={onOpenSearch}
      >
        <Icon icon={SearchRowGlyph} size="sm" color="inherit" />
        Search
      </button>
      <button
        className={`${ACTION_ROW} ${isMemoryRoute(activePage) ? 'bg-accent text-foreground' : ''}`}
        onClick={() => onNavigate('memory')}
      >
        <Icon icon={MemoryGlyph} size="sm" color="inherit" />
        Memory
        {memoryAttentionCount > 0 && (
          <span
            className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
            aria-live="polite"
            aria-label={`${memoryAttentionCount} memory proposals need review`}
          >
            {memoryAttentionCount}
          </span>
        )}
      </button>
      <button className={`${ACTION_ROW} ${isPlansRoute(activePage) ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('plans')}>
        <SquareKanban className="size-4" />
        Plans
      </button>
      <button className={`${ACTION_ROW} ${isLoopsRoute(activePage) ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('loops')}>
        <Icon icon={LoopGlyph} size="sm" color="inherit" />
        Loops
        {attentionCount > 0 && <RailCount count={attentionCount} noun="Run" />}
      </button>
    </div>
  );
}
