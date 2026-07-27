export function centerTerminalBottomGutter(bottomInset: number): string {
  const boundedInset = Number.isFinite(bottomInset) ? Math.max(0, Math.ceil(bottomInset)) : 0;
  return `calc(${boundedInset}px + var(--docked-composer-gap))`;
}
