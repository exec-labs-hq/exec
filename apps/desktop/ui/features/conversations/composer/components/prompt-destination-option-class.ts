/** Shared geometry and selected-state styling for each destination row. */
export function promptDestinationOptionClassName(selected: boolean): string {
  return (
    'flex h-10 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none '
    + 'transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted '
    + 'disabled:cursor-wait disabled:opacity-60 '
    + (selected ? 'bg-accent' : '')
  );
}
