import { invokeFinite } from './client.js';
import type { WakeStatus } from './event-contract.js';
import { isBrowserPreview } from './runtime.js';

export type VoiceScreenTool = 'pencil' | 'area';

/** The Option key held to talk. Mirrors `hotkey::TalkKeys` in the native shell. */
export type TalkKeys = 'left_option' | 'right_option';

/** The Control key held to dictate. Mirrors `hotkey::DictateKey` in the native shell. */
export type DictateKey = 'left_control' | 'right_control';

/** Mirrors the native `VoicePreferences`, which is the only validator. */
export interface VoicePreferences {
  enabled: boolean;
  talkKeys: TalkKeys;
  screenTool: VoiceScreenTool;
  /** `null` follows the voice Exec chooses. */
  voice: string | null;
  /** Exec answers out loud. When off, voice only turns speech into text for the chat. */
  spokenReplies: boolean;
  /** Saying "Hey Exec" starts a hands-free call. Off until chosen. */
  wakeWord: boolean;
  /** Hold the dictation key to type what you say into any app. */
  dictation: boolean;
  dictateKey: DictateKey;
  /** A language tag such as `hi`, or `null` to detect it from speech. */
  dictationLanguage: string | null;
  /** Play the start and stop sounds around a dictation take. */
  dictationSounds: boolean;
}

/** What Settings renders: the saved choices, whether voice is running now, and the voices on offer. */
export interface VoiceSettingsView {
  preferences: VoicePreferences;
  /** Voice starts with the app, so this differs from `preferences.enabled` until a restart. */
  active: boolean;
  voices: readonly string[];
  /** Whether the wake phrase is being listened for; `null` until the voice host has said. */
  wakeStatus: WakeStatus | null;
}

const PREVIEW_VOICES = ['Puck', 'Achird', 'Zephyr', 'Aoede'] as const;
let previewView: VoiceSettingsView = {
  preferences: {
    enabled: true, talkKeys: 'left_option', screenTool: 'pencil', voice: null, spokenReplies: true, wakeWord: false,
    dictation: true, dictateKey: 'left_control', dictationLanguage: null, dictationSounds: true,
  },
  active: true,
  voices: PREVIEW_VOICES,
  wakeStatus: 'off',
};

/** The last preferences seen, so a hot path can ask "are replies spoken?" without a round trip. */
let lastSeen: VoicePreferences | null = null;
const remember = (view: VoiceSettingsView): VoiceSettingsView => {
  lastSeen = view.preferences;
  return view;
};

/** The saved talk keys, and the default pair until preferences have been read. */
export const savedTalkKeys = (): TalkKeys => lastSeen?.talkKeys ?? 'left_option';

/** False until preferences have been read once, which errs toward the older, text-only behavior. */
export const spokenRepliesEnabled = (): boolean => lastSeen?.spokenReplies === true;

/** Read the saved voice preferences. */
export const voiceSettingsGet = (): Promise<VoiceSettingsView> =>
  isBrowserPreview
    ? Promise.resolve(remember(previewView))
    : invokeFinite<VoiceSettingsView>('voice_settings_get').then(remember);

/** Replace the saved voice preferences. The whole object is sent so edits cannot merge badly. */
export const voiceSettingsSet = (preferences: VoicePreferences): Promise<VoiceSettingsView> => {
  if (!isBrowserPreview) return invokeFinite<VoiceSettingsView>('voice_settings_set', { preferences }).then(remember);
  previewView = { ...previewView, preferences };
  return Promise.resolve(remember(previewView));
};

/**
 * Lock (`paused: true`) or unlock (`paused: false`) native voice and dictation shortcuts under a
 * monotonic `lease`. Native starts default-deny (locked) until an authenticated, onboarded renderer
 * owner unlocks it, and rejects stale leases from superseded owners. A no-op in a browser preview.
 */
export const voiceKeysPause = (paused: boolean, lease?: number): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite<void>('voice_keys_pause', { paused, ...(lease !== undefined ? { lease } : {}) });

/** One short spoken sample, as base64 audio the page can decode. */
export interface VoicePreview {
  mime: string;
  audio: string;
}

/** A short spoken sample of one voice, so it can be heard before it is chosen. */
export const voicePreview = (voice: string): Promise<VoicePreview> =>
  isBrowserPreview
    ? Promise.reject(new Error('Voice samples need the desktop app.'))
    : invokeFinite<VoicePreview>('voice_preview', { voice });
