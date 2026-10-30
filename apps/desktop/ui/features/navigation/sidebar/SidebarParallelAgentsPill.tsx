/** Words for how many agents are working at once across every workspace. */
export function parallelAgentsLabel(activeCount: number): string | null {
  if (activeCount <= 0) return null;
  return activeCount === 1 ? '1 agent working' : `${activeCount} agents in parallel`;
}

/**
 * The footer indicator for agents working at the same time. It shows nothing
 * when nothing runs, and opens the active workspace's agents panel when pressed.
 */
export function SidebarParallelAgentsPill({
  activeCount,
  onOpen,
}: {
  activeCount: number;
  onOpen: () => void;
}): React.JSX.Element | null {
  const label = parallelAgentsLabel(activeCount);
  if (!label) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${label}. Show agents.`}
      className="flex h-6 w-full items-center gap-1.5 rounded-pill border border-border bg-muted/30 px-2 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
    >
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="size-3 shrink-0 animate-spin text-icon-muted">
        <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="2" strokeOpacity="0.35" />
        <path d="M13.75 8a5.75 5.75 0 0 0-5.75-5.75" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span className="truncate">{label}</span>
    </button>
  );
}
