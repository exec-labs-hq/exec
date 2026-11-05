import { Popover } from '@astryxdesign/core/Popover';
import { Cpu } from 'lucide-react';
import { useState } from 'react';

import { formatBytes, formatCpu, memoryTone } from '../model/format.js';
import { useProcessResources } from '../runtime/useProcessResources.js';

const TONE = { normal: 'text-muted-foreground', high: 'text-warning', critical: 'text-destructive' } as const;

/** Memory used by running agents, with the biggest consumers one click away. */
export function ResourceChip(): React.JSX.Element | null {
  const resources = useProcessResources();
  const [open, setOpen] = useState(false);
  // Nothing to show until an agent has started something.
  if (!resources || resources.processCount === 0) return null;
  const memory = formatBytes(resources.rssBytes);
  return (
    <Popover label="Agent resource usage" isOpen={open} onOpenChange={setOpen} isModal={false}
      width="16rem" placement="below" alignment="end" hasCloseButton={false} style={{ padding: 0 }}
      className="overflow-hidden rounded-card border border-border-strong bg-floating-panel shadow-floating"
      content={(
        <div className="flex flex-col">
          <dl className="grid grid-cols-3 gap-2 border-b border-border px-3 py-2">
            {[['Memory', memory], ['CPU', formatCpu(resources.cpuPercent)], ['Processes', String(resources.processCount)]].map(([term, value]) => (
              <div key={term}>
                <dt className="type-hint normal-case tracking-normal text-muted-foreground">{term}</dt>
                <dd className="type-caption font-medium tabular-nums text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          <ul className="px-3 py-1.5" aria-label="Largest agent processes">
            {resources.top.map((process, index) => (
              <li key={`${process.name}-${index}`} className="flex items-center justify-between gap-3 py-0.5 type-caption">
                <span className="truncate text-foreground">{process.name}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(process.rssBytes)}</span>
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-3 py-1.5 type-hint normal-case tracking-normal text-muted-foreground">
            Agents and the shells and tools they started.
          </p>
        </div>
      )}>
      <button type="button" aria-label={`Agent resource usage, ${memory} memory`}
        className={`flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium tabular-nums transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${open ? 'bg-muted text-foreground' : TONE[memoryTone(resources.rssBytes)]}`}>
        <Cpu className="size-3" aria-hidden="true" />
        {memory}
      </button>
    </Popover>
  );
}
