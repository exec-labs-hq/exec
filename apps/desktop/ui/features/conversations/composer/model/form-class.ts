/** Border, surface and focus treatment of the composer form for its layout and drag/focus state. */
export function composerFormClassName({ layout, expanded, dragOver, compact = false }: {
  layout: 'home' | 'docked';
  expanded: boolean;
  compact?: boolean;
  dragOver: boolean;
}): string {
  const border = dragOver
    ? 'border-primary ring-1 ring-primary/20'
    : 'border-border focus-within:border-(--composer-focus-border)';
  return 'relative flex w-full min-w-0 flex-col overflow-visible transition-[border-color,box-shadow,padding] duration-(--duration-medium) ease-emphasized ' +
    (expanded ? '' : 'pb-4 ') +
    (compact
      ? `rounded-card border bg-card ${border}`
      : layout === 'home'
        ? `rounded-card border bg-card pl-4 pr-1 shadow-home-composer focus-within:shadow-home-composer-focus ${border}`
        : `rounded-t-dock border border-b-0 bg-card/90 shadow-inset-hairline backdrop-blur-xl ${border}`);
}

/** The line under the selector for a Home notice, or null when there is none. */
export function composerNotice(notice: 'free-flow' | 'terminal-repository-required' | null, agentName: string | undefined): string | null {
  if (notice === 'free-flow') return 'Free-flow starts work immediately. Plan mode asks your selected agent for a short plan first.';
  return notice ? `Choose a repository for ${agentName ?? 'this agent'} to work in.` : null;
}

/** A scoped document names its title; otherwise the caller's placeholder applies. */
export function composerPlaceholder(
  document: { title: string } | null | undefined,
  fallback: string | undefined,
): string | undefined {
  return document ? `Ask an agent to edit ${document.title}...` : fallback;
}
