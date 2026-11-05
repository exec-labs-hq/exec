import { Tooltip } from '@astryxdesign/core/Tooltip';

/** Live count of agents mid-turn. Renders nothing when none are, so an idle bar stays quiet. */
export function AgentActivityChip({ working }: { working: number }): React.JSX.Element | null {
  if (working <= 0) return null;
  const label = working === 1 ? '1 agent working' : `${working} agents working`;
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <span role="status" aria-label={label}
        className="flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
        <span aria-hidden="true" className="relative flex size-1.5">
          <span className="absolute inset-0 animate-ping rounded-full bg-agent/60 motion-reduce:hidden" />
          <span className="relative size-1.5 rounded-full bg-agent" />
        </span>
        {working}
      </span>
    </Tooltip>
  );
}
