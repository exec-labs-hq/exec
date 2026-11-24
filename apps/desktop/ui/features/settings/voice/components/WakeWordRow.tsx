import { Switch } from '@astryxdesign/core/Switch';

import type { WakeStatus } from '../../../../platform/tauri/event-contract.js';
import { SettingsRow } from '../../primitives/public.js';
import { wakeDescription } from '../model/wake.js';

interface WakeWordRowProps {
  wanted: boolean;
  voiceOn: boolean;
  status: WakeStatus | null;
  onChange: (wanted: boolean) => void;
}

/** Start a hands-free call by saying "Hey Exec". Off until chosen, because it keeps the mic open. */
export function WakeWordRow({ wanted, voiceOn, status, onChange }: WakeWordRowProps): React.JSX.Element {
  return (
    <SettingsRow
      title="Wake word"
      description={wakeDescription(wanted, voiceOn, status)}
      control={(
        <Switch
          label="Wake word"
          isLabelHidden
          size="sm"
          isDisabled={!voiceOn}
          value={wanted}
          onChange={onChange}
        />
      )}
    />
  );
}
