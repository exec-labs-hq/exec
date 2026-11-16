import { useState } from 'react';

import type { TalkKeys } from '../../../../platform/tauri/voice-settings.js';
import { SettingsButton, SettingsGroup, SettingsRow, SettingsSegmented } from '../../primitives/public.js';
import { handsFreeKeycaps, TALK_KEYS_OPTIONS, talkKeycaps } from '../model/preferences.js';
import { ShortcutKeys } from './ShortcutKeys.js';

/** The keys that talk to Exec. The key is shown as a keycap, and Change offers the other side. */
export function VoiceShortcutsGroup({ name, talkKeys, onChange }: {
  /** The name of the voice in use, as the voice answers to it. */
  name: string;
  talkKeys: TalkKeys;
  onChange: (talkKeys: TalkKeys) => void;
}): React.JSX.Element {
  const [choosing, setChoosing] = useState(false);
  return (
    <SettingsGroup title="Shortcuts" labelledBy="voice-shortcut-heading">
      <SettingsRow
        title="Push to talk"
        description={`Hold this key to talk to ${name} from any app. Release to send.`}
        control={(
          <>
            <ShortcutKeys keys={talkKeycaps(talkKeys)} />
            <SettingsButton label={choosing ? 'Done' : 'Change'} onClick={() => setChoosing(!choosing)} />
          </>
        )}
      >
        {choosing && (
          <div className="flex">
            <SettingsSegmented<TalkKeys>
              ariaLabel="Push to talk keys"
              value={talkKeys}
              options={TALK_KEYS_OPTIONS}
              onChange={(next) => {
                onChange(next);
                setChoosing(false);
              }}
            />
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        title="Hands-free"
        description="While holding the talk key, press the Command key beside it to keep listening. Do it again or press Escape to end the call."
        control={(
          <div className="flex items-center gap-2">
            <ShortcutKeys keys={handsFreeKeycaps(talkKeys)} />
          </div>
        )}
      />
      <SettingsRow
        title="Stop"
        description="Stop listening or speaking at any time."
        control={<ShortcutKeys keys={[{ symbol: '', name: 'esc' }]} />}
      />
    </SettingsGroup>
  );
}
