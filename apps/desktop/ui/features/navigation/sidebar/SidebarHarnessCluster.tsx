import { ChevronDown } from 'lucide-react';
import { HarnessIcon } from '../../agents/HarnessIcon.js';

export interface SidebarHarnessClusterProps {
  harnessIds: string[];
  totalAgents?: number;
  hasAttention?: boolean;
  isWorking?: boolean;
  onClick: (e: React.MouseEvent) => void;
  isOpen?: boolean;
}

/**
 * Sleek, ultra-compact harness opener button matching Astryx tokens.
 * Displays only the tightly compacted overlapping harness vendor icons and a micro chevron.
 */
export function SidebarHarnessCluster({
  harnessIds,
  totalAgents = 1,
  onClick,
  isOpen,
}: SidebarHarnessClusterProps): React.JSX.Element {
  const uniqueHarnesses = harnessIds.length > 0
    ? [...new Set(harnessIds)].slice(0, 3)
    : ['opencode', 'claude_code'];

  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-label={`${totalAgents} active agents. Click to open orchestration details.`}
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
