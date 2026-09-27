import { Tooltip } from '@astryxdesign/core/Tooltip';

import type { AgentToolCapacity } from '../../../../platform/tauri/agent-tool-capacity.js';

export interface AgentToolCapacityIndicatorProps {
  browser: AgentToolCapacity | null;
  computer: AgentToolCapacity | null;
}

interface CapacityItem {
  label: 'Browser' | 'Computer';
  value: AgentToolCapacity;
}

/** Compact, aggregate-only availability for agent browser and Computer Use tools. */
export function AgentToolCapacityIndicator({
  browser,
  computer,
}: AgentToolCapacityIndicatorProps): React.JSX.Element | null {
  const capacities: CapacityItem[] = [
    ...(browser ? [{ label: 'Browser' as const, value: browser }] : []),
    ...(computer ? [{ label: 'Computer' as const, value: computer }] : []),
  ];
  if (capacities.length === 0) return null;

  return (
    <div aria-live="polite" className="flex shrink-0 items-center gap-1 self-center">
      {capacities.map((capacity) => (
        <Tooltip key={capacity.label} content={formatDetail(capacity)} hasHoverIndication={false}>
          <span
            aria-label={formatDetail(capacity)}
            className={
              'flex h-6 items-center rounded-sm border px-2 text-[10px] font-medium '
              + (capacity.value.active === capacity.value.limit
                ? 'border-destructive/40 bg-destructive/10 text-destructive'
                : 'border-border bg-muted/60 text-muted-foreground')
            }
          >
            {formatCapacity(capacity)}
          </span>
        </Tooltip>
      ))}
    </div>
  );
}

function formatCapacity({ label, value }: CapacityItem): string {
  return `${label} ${value.active}/${value.limit}`;
}

function formatDetail({ label, value }: CapacityItem): string {
  const noun = label === 'Browser' ? 'browser tabs' : 'Computer Use sessions';
  const state = value.active === value.limit ? 'limit reached' : 'available';
  return `${label}: ${value.active} of ${value.limit} ${noun} in use - ${state}.`;
}
