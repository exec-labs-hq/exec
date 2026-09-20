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
 * Sleek, ultra-compact harness opener button matching Astryx tokens.
 * Displays only the tightly compacted overlapping harness vendor icons and a micro chevron.
 */
export function SidebarHarnessCluster({
  harnessIds,
  totalAgents,
  onClick,
  isOpen,
}: SidebarHarnessClusterProps): React.JSX.Element | null {
  // Placeholder vendor icons would claim agents that do not exist.
  if (harnessIds.length === 0) return null;
  const uniqueHarnesses = [...new Set(harnessIds)].slice(0, 3);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-label={`${totalAgents} delegated ${totalAgents === 1 ? 'worker' : 'workers'}. Show workers.`}
      className={`group/cluster flex h-5 items-center gap-1 rounded-sm border px-1.25 text-[10.5px] transition-colors duration-(--duration-fast) outline-none ${
        isOpen
          ? 'border-border-strong bg-accent text-foreground'
          : 'border-border/50 bg-muted/30 text-muted-foreground hover:border-border hover:bg-accent/30 hover:text-foreground'
      }`}
    >
      {/* Compacted overlapping harness icons */}
      <div className="flex items-center -space-x-1.5">
        {uniqueHarnesses.map((harnessId, index) => (
          <div
            key={`${harnessId}-${index}`}
            className="flex size-3 shrink-0 items-center justify-center"
            style={{ zIndex: 10 - index }}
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
