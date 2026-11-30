import type { DictateKey, TalkKeys, VoiceScreenTool } from '../../../platform/tauri/voice-settings.js';
import type { KeyStepId } from './steps.js';

/** One physical modifier key, as the keyboard picture and the practice both need it. */
export interface PracticeKey {
  /** `KeyboardEvent.code`, which tells the left and right keys apart. */
  code: 'ControlLeft' | 'ControlRight' | 'AltLeft' | 'AltRight' | 'MetaLeft' | 'MetaRight';
  symbol: string;
  /** Spoken and shown name, with the side, because the side is the choice. */
  name: string;
}

/** The keys this Mac uses. Mirrors the saved voice preferences, defaulting like the native shell. */
export interface VoiceKeys {
  talkKeys: TalkKeys;
  dictateKey: DictateKey;
  screenTool: VoiceScreenTool;
  /** False when voice is switched off in Settings, so the talk keys do nothing. */
  voiceOn: boolean;
  /** Dictation runs on voice, so it needs both switches on. */
  dictationOn: boolean;
}

export const DEFAULT_VOICE_KEYS: VoiceKeys = {
  talkKeys: 'left_option', dictateKey: 'left_control', screenTool: 'pencil', voiceOn: true, dictationOn: true,
};

const CONTROL = {
  left: { code: 'ControlLeft', symbol: '⌃', name: 'left control' },
  right: { code: 'ControlRight', symbol: '⌃', name: 'right control' },
} as const satisfies Record<string, PracticeKey>;
const OPTION = {
  left: { code: 'AltLeft', symbol: '⌥', name: 'left option' },
  right: { code: 'AltRight', symbol: '⌥', name: 'right option' },
} as const satisfies Record<string, PracticeKey>;
const COMMAND = {
  left: { code: 'MetaLeft', symbol: '⌘', name: 'left command' },
  right: { code: 'MetaRight', symbol: '⌘', name: 'right command' },
} as const satisfies Record<string, PracticeKey>;

/**
 * The keys a step asks for, in the order they are pressed.
 * Hands-free is the talk key held, then the Command key on the same side, exactly as the native chord.
 */
export function stepKeys(step: KeyStepId, keys: VoiceKeys): readonly PracticeKey[] {
  const talkSide = keys.talkKeys === 'right_option' ? 'right' : 'left';
  if (step === 'dictation') return [CONTROL[keys.dictateKey === 'right_control' ? 'right' : 'left']];
  if (step === 'voice') return [OPTION[talkSide]];
  return [OPTION[talkSide], COMMAND[talkSide]];
}

/**
 * How long the keys must stay down before the step counts as tried.
 * Dictation and talk are hold gestures; hands-free locks the moment Command lands.
 */
export function holdMs(step: KeyStepId): number {
  return step === 'hands_free' ? 0 : 600;
}

/** "left control", or "left option + left command", for sentences and labels. */
export function keysLabel(keys: readonly PracticeKey[]): string {
  return keys.map((key) => key.name).join(' + ');
}
