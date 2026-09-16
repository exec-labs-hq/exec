import { Icon } from '@astryxdesign/core/Icon';
import { isLoopsRoute } from '../../loops/public.js';
import { isPlansRoute } from '../../plans/public.js';
import {
  LoopGlyph,
  NewGlyph,
  PlanGlyph,
  SearchRowGlyph,
} from '../../../components/icons/index.js';
import { ACTION_ROW } from './model.js';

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
  onNavigate,
  onOpenSearch,
  planAttentionCount,
  searchOpen,
}: {
  activePage: string;
  attentionCount: number;
  onNavigate: (target: string) => void;
  onOpenSearch: () => void;
  planAttentionCount: number;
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
      <button className={`${ACTION_ROW} ${isPlansRoute(activePage) ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('plans')}>
        <Icon icon={PlanGlyph} size="sm" color="inherit" />
        Plans
        {planAttentionCount > 0 && <RailCount count={planAttentionCount} noun="plan" />}
      </button>
      <button className={`${ACTION_ROW} ${isLoopsRoute(activePage) ? 'bg-accent text-foreground' : ''}`} onClick={() => onNavigate('loops')}>
        <Icon icon={LoopGlyph} size="sm" color="inherit" />
        Loops
        {attentionCount > 0 && <RailCount count={attentionCount} noun="Run" />}
      </button>
    </div>
  );
}
