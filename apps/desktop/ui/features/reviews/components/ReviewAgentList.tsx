import { HarnessIcon } from '../../agents/public.js';
import type { ReviewAgentOption } from '../model/review-agent-options.js';

export interface ReviewAgentListProps {
  agents: readonly ReviewAgentOption[];
  selectedKey: string;
  disabled?: boolean;
  onSelect: (key: string) => void;
}

/** Accessible, Settings-styled radio list of available review coding agents. */
export function ReviewAgentList({
  agents,
  selectedKey,
  disabled = false,
  onSelect,
}: ReviewAgentListProps): React.JSX.Element {
  const handleKeyDown = (event: React.KeyboardEvent, index: number): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextAgent = agents[(index + 1) % agents.length];
      if (nextAgent) onSelect(nextAgent.key);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prevAgent = agents[(index - 1 + agents.length) % agents.length];
      if (prevAgent) onSelect(prevAgent.key);
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label="Coding agent"
      className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline"
    >
      {agents.length === 0 ? (
        <div className="px-4 py-6 text-center">
          <p className="type-caption font-medium text-foreground">No coding agents available</p>
          <p className="mt-1 type-hint text-muted-foreground">
            Enable a coding agent in Settings to start a review.
          </p>
        </div>
      ) : (
        <div className="max-h-56 overflow-y-auto divide-y divide-border">
          {agents.map((agent, index) => {
            const isSelected = selectedKey === agent.key;
            return (
              <button
                key={agent.key}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={isSelected ? 0 : -1}
                disabled={disabled}
                onClick={() => onSelect(agent.key)}
                onKeyDown={(event) => handleKeyDown(event, index)}
                className={
                  'group flex w-full items-center gap-3 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) '
                  + (isSelected
                    ? 'bg-muted/70'
                    : 'hover:bg-muted/40 focus-visible:bg-muted/50')
                }
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-foreground">
                  <HarnessIcon harnessId={agent.icon} label="" size="sm" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate type-caption font-medium text-foreground">
                      {agent.displayName}
                    </span>
                    <span className="rounded-full border border-border/50 bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                      {agent.kind === 'managed' ? 'Chat' : 'Terminal'}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate type-micro text-muted-foreground">
                    {agent.subtitle}
                  </p>
                </div>
                <div
                  aria-hidden="true"
                  className={
                    'flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors duration-(--duration-fast) '
                    + (isSelected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border-strong bg-surface group-hover:border-foreground/40')
                  }
                >
                  {isSelected && <div className="size-1.5 rounded-full bg-background" />}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
