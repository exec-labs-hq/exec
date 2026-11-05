export type KeepAwakeMode = 'on' | 'auto' | 'off';

/** Stay awake while an agent works until the person chooses otherwise. */
export const DEFAULT_KEEP_AWAKE_MODE: KeepAwakeMode = 'auto';

export const KEEP_AWAKE_STORAGE_KEY = 'exec.keepAwake.mode';

export const KEEP_AWAKE_TITLE = 'Keep computer awake';
export const KEEP_AWAKE_LID_NOTE = 'Prevents idle sleep with the lid open; closing the lid still puts this Mac to sleep.';

export const KEEP_AWAKE_OPTIONS: readonly { mode: KeepAwakeMode; label: string; hint: string }[] = [
  { mode: 'on', label: 'On', hint: 'Keep this computer awake continuously' },
  { mode: 'auto', label: 'Agent', hint: 'Stay awake while an agent is working' },
  { mode: 'off', label: 'Off', hint: 'Allow normal system sleep behavior' },
];

export function keepAwakeLabel(mode: KeepAwakeMode): string {
  return KEEP_AWAKE_OPTIONS.find((option) => option.mode === mode)?.label ?? 'Off';
}

export function parseKeepAwakeMode(raw: string | null): KeepAwakeMode {
  return raw === 'on' || raw === 'off' || raw === 'auto' ? raw : DEFAULT_KEEP_AWAKE_MODE;
}

export function shouldStayAwake(mode: KeepAwakeMode, workingAgents: number): boolean {
  return mode === 'on' || (mode === 'auto' && workingAgents > 0);
}
