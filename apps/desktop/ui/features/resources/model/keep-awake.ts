export type KeepAwakeMode = 'on' | 'auto' | 'off';

/** Stay awake while an agent works until the person chooses otherwise. */
export const DEFAULT_KEEP_AWAKE_MODE: KeepAwakeMode = 'auto';

export const KEEP_AWAKE_STORAGE_KEY = 'exec.keepAwake.mode';

export const KEEP_AWAKE_OPTIONS: readonly { mode: KeepAwakeMode; label: string; hint: string }[] = [
  { mode: 'on', label: 'On', hint: 'Keep this computer awake continuously' },
  { mode: 'auto', label: 'Agent', hint: 'Stay awake while an agent is working' },
  { mode: 'off', label: 'Off', hint: 'Allow normal system sleep behavior' },
];

export function keepAwakeLabel(mode: KeepAwakeMode, active?: boolean): string {
  if (mode === 'on') return active === false ? 'Off' : 'On';
  if (mode === 'auto') return active === true ? 'Agent (active)' : 'Agent';
  return 'Off';
}

/** The next mode in On, Agent, Off order, wrapping around. */
export function nextKeepAwakeMode(mode: KeepAwakeMode): KeepAwakeMode {
  const index = KEEP_AWAKE_OPTIONS.findIndex((option) => option.mode === mode);
  return KEEP_AWAKE_OPTIONS[(index + 1) % KEEP_AWAKE_OPTIONS.length]?.mode ?? DEFAULT_KEEP_AWAKE_MODE;
}

export function parseKeepAwakeMode(raw: string | null): KeepAwakeMode {
  return raw === 'on' || raw === 'off' || raw === 'auto' ? raw : DEFAULT_KEEP_AWAKE_MODE;
}

export function shouldStayAwake(mode: KeepAwakeMode, workingAgents: number): boolean {
  return mode === 'on' || (mode === 'auto' && workingAgents > 0);
}
