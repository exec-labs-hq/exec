import type { VoiceSettingsView } from '../../../../platform/tauri/voice-settings.js';
import { SettingsStatus, type SettingsStatusTone } from '../../primitives/public.js';
import { voiceState } from '../model/preferences.js';

const CHIP: Readonly<Record<ReturnType<typeof voiceState>, { label: string; tone: SettingsStatusTone }>> = {
  running: { label: 'On', tone: 'success' },
  restart: { label: 'Restart to apply', tone: 'attention' },
  off: { label: 'Off', tone: 'neutral' },
};

/** Whether voice is running right now, which can differ from what is saved until a restart. */
export function VoiceStatusChip({ view }: { view: VoiceSettingsView }): React.JSX.Element {
  const chip = CHIP[voiceState(view)];
  return <SettingsStatus label={chip.label} tone={chip.tone} />;
}
