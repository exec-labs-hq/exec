export function runRestartLabel(reseatCount: number): string | null {
  if (reseatCount === 0) return null;
  return `restarted ${reseatCount} ${reseatCount === 1 ? 'time' : 'times'}`;
}
