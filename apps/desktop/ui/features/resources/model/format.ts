const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** "820 MB" under a gigabyte, "1.4 GB" above, so the chip never grows past six characters. */
export function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  return `${Math.max(0, Math.round(bytes / MB))} MB`;
}

export function formatCpu(percent: number): string {
  return `${Math.round(percent)}%`;
}

/** Quiet until memory is worth noticing; only the label changes colour, never the layout. */
export function memoryTone(bytes: number): 'normal' | 'high' | 'critical' {
  if (bytes >= 6 * GB) return 'critical';
  if (bytes >= 3 * GB) return 'high';
  return 'normal';
}

const WORKING_STATES: ReadonlySet<string> = new Set(['working', 'creating']);

export function countWorkingAgents(states: Readonly<Record<string, string>>): number {
  let count = 0;
  for (const state of Object.values(states)) if (WORKING_STATES.has(state)) count += 1;
  return count;
}
