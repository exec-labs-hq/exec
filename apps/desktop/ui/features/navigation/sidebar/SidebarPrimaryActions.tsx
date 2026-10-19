import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Library, SquareKanban } from 'lucide-react';
import { isLoopsRoute } from '../../loops/public.js';
import { isPlansRoute } from '../../plans/public.js';
import {
  HomeGlyph,
  LoopGlyph,
  MemoryGlyph,
  SearchRowGlyph,
} from '../../../components/icons/index.js';
import { ACTION_ROW, ACTION_ROW_COLLAPSED } from './model.js';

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

interface RailButtonProps {
  active: boolean;
  badge?: React.JSX.Element | null;
  collapsed: boolean;
  icon: React.JSX.Element;
  label: string;
  onClick: () => void;
  /** Whether the badge is an attention signal that must survive collapsing. */
  hasAttention?: boolean;
  popup?: { expanded: boolean };
}

/** One rail action: icon + label when expanded, icon only (labelled) when collapsed. */
function RailButton({ active, badge, collapsed, hasAttention = false, icon, label, onClick, popup }: RailButtonProps): React.JSX.Element {
  const button = (
    <button
      type="button"
      className={`${collapsed ? ACTION_ROW_COLLAPSED : ACTION_ROW} ${active ? 'bg-accent text-foreground' : ''}`}
      aria-label={collapsed ? label : undefined}
      aria-haspopup={popup ? 'dialog' : undefined}
      aria-expanded={popup?.expanded}
      onClick={onClick}
    >
      {icon}
      {collapsed ? (
        hasAttention && <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" />
      ) : (
        <>
          {label}
          {badge}
        </>
      )}
    </button>
  );
  return collapsed ? <Tooltip content={label} placement="end" hasHoverIndication={false}>{button}</Tooltip> : button;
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
        active={activePage === 'library'}
        collapsed={collapsed}
        icon={<Library className="size-4" />}
        label="Library"
        onClick={() => onNavigate('library')}
      />
      <RailButton
        active={isMemoryRoute(activePage)}
        badge={memoryAttentionCount > 0 ? (
          <span
            className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground"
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
