import { ChevronDown } from 'lucide-react';
import { HarnessIcon } from '../../agents/HarnessIcon.js';

export interface SidebarHarnessClusterProps {
  /** The agents actually running. An empty cluster is not rendered at all. */
  harnessIds: string[];
  totalAgents: number;
  onClick: (e: React.MouseEvent) => void;
  isOpen?: boolean;
}

/**
 * Fixed design by @abd (design owner). Please check with him before changing.
 * Sleek, ultra-compact harness opener button matching Astryx tokens.
 * Displays up to 4 clearly spaced harness vendor icons and a micro chevron.
 */
export function SidebarHarnessCluster({
  harnessIds,
  totalAgents,
  onClick,
  isOpen,
}: SidebarHarnessClusterProps): React.JSX.Element | null {
  // Placeholder vendor icons would claim agents that do not exist.
  if (harnessIds.length === 0) return null;
  // Up to 4 unique harness icons in the card cluster; the popover reveals all sessions.
  const uniqueHarnesses = [...new Set(harnessIds)].slice(0, 4);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-label={`${totalAgents} active ${totalAgents === 1 ? 'session' : 'sessions'}. Show sessions.`}
      className={`group/cluster flex h-5 items-center gap-1 rounded-sm border px-1.25 text-[10.5px] transition-colors duration-(--duration-fast) outline-none ${
        isOpen
          ? 'border-border-strong bg-accent text-foreground'
          : 'border-border/50 bg-muted/30 text-muted-foreground hover:border-border interactive-surface hover:text-foreground'
      }`}
    >
      {/* Spaced harness vendor icons so each engine is distinct and recognizable */}
      <div className="flex items-center gap-1">
        {uniqueHarnesses.map((harnessId, index) => (
          <div
            key={`${harnessId}-${index}`}
            className="flex size-3.5 shrink-0 items-center justify-center"
          >
            <HarnessIcon harnessId={harnessId} label={harnessId} size="sm" />
          </div>
        ))}
      </div>

      {/* Micro dropdown chevron */}
      <ChevronDown
        className={`size-2.5 text-muted-foreground transition-transform duration-(--duration-fast) group-hover/cluster:text-foreground ${
          isOpen ? 'rotate-180' : ''
        }`}
      />
    </button>
  );
}
