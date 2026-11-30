import { useState } from 'react';

import type { DictateKey, TalkKeys, VoicePreferences, VoiceScreenTool } from '../../../../platform/tauri/voice-settings.js';
import { SettingsButton, SettingsGroup, SettingsRow, SettingsSegmented } from '../../primitives/public.js';
import { DICTATE_KEY_OPTIONS, dictateKeycaps } from '../model/dictation.js';
import { handsFreeKeycaps, TALK_KEYS_OPTIONS, talkKeycaps } from '../model/preferences.js';
import { ShortcutKeys } from './ShortcutKeys.js';

/** The keys that talk to Exec and the key that dictates. Each shows as a keycap, and Change offers the others. */
export function VoiceShortcutsGroup({ preferences, onChange }: {
  preferences: VoicePreferences;
  onChange: (patch: Partial<VoicePreferences>) => void;
}): React.JSX.Element {
  const { talkKeys, dictateKey } = preferences;
  const [choosing, setChoosing] = useState(false);
  const [choosingDictation, setChoosingDictation] = useState(false);
  // Dictation runs on the voice host, so it follows the voice switch as well as its own.
  const dictationOff = !preferences.dictation || !preferences.enabled;
  return (
    <SettingsGroup title="Shortcuts" labelledBy="voice-shortcut-heading">
      <SettingsRow
        title="Push to talk"
        description="Hold this key to speak from any app. Release to send."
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
                onChange({ talkKeys: next });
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
        title="Screen tool"
        description="Choose the default tool. Hold the talk key to switch tools at the top of the screen before you drag."
      >
        <fieldset className="m-0 flex min-w-0 border-0 p-0 disabled:pointer-events-none disabled:opacity-50" disabled={!preferences.enabled || !preferences.spokenReplies}>
          <SettingsSegmented<VoiceScreenTool>
            ariaLabel="Screen tool"
            value={preferences.screenTool}
            options={[{ value: 'pencil', label: 'Magic Pencil' }, { value: 'area', label: 'Select Area' }]}
            onChange={(screenTool) => { if (screenTool !== preferences.screenTool) onChange({ screenTool }); }}
          />
        </fieldset>
      </SettingsRow>
      <SettingsRow
        title="Dictation"
        description="Hold to dictate into the app you are in. Pressing any other key or a mouse button with it held cancels, so shortcuts keep working."
        control={(
          <>
            <ShortcutKeys keys={dictateKeycaps(dictateKey)} />
            <SettingsButton label={choosingDictation ? 'Done' : 'Change'} disabled={dictationOff} onClick={() => setChoosingDictation(!choosingDictation)} />
          </>
        )}
      >
        {choosingDictation && !dictationOff && (
          <div className="flex">
            <SettingsSegmented<DictateKey>
              ariaLabel="Dictation key"
              value={dictateKey}
              options={DICTATE_KEY_OPTIONS}
              onChange={(next) => {
                onChange({ dictateKey: next });
                setChoosingDictation(false);
              }}
            />
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        title="Stop"
        description="Stop listening or speaking at any time."
        control={<ShortcutKeys keys={[{ symbol: '', name: 'esc' }]} />}
      />
    </SettingsGroup>
  );
}
