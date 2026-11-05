export type KeepAwakeMode = 'off' | 'agents' | 'always';

export const KEEP_AWAKE_STORAGE_KEY = 'exec.keepAwake.mode';

export const KEEP_AWAKE_OPTIONS: readonly { mode: KeepAwakeMode; label: string; hint: string }[] = [
  { mode: 'off', label: 'Off', hint: 'Your Mac sleeps as usual.' },
  { mode: 'agents', label: 'While agents work', hint: 'Awake only during an agent turn.' },
  { mode: 'always', label: 'Always', hint: 'Awake until you switch it off.' },
];

export function parseKeepAwakeMode(raw: string | null): KeepAwakeMode {
  return raw === 'agents' || raw === 'always' ? raw : 'off';
}

export function shouldStayAwake(mode: KeepAwakeMode, workingAgents: number): boolean {
  return mode === 'always' || (mode === 'agents' && workingAgents > 0);
}
