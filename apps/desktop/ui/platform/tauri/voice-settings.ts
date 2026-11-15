import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/** The two right-hand modifiers held together to talk. Mirrors `hotkey::TalkKeys` in the native shell. */
export type TalkKeys = 'option_command' | 'option_control' | 'command_control';

/** Mirrors the native `VoicePreferences`, which is the only validator. */
export interface VoicePreferences {
  enabled: boolean;
  talkKeys: TalkKeys;
  /** `null` follows the voice Exec chooses. */
  voice: string | null;
  /** Exec answers out loud. When off, voice only turns speech into text for the chat. */
  spokenReplies: boolean;
}

/** What Settings renders: the saved choices, whether voice is running now, and the voices on offer. */
export interface VoiceSettingsView {
  preferences: VoicePreferences;
  /** Voice starts with the app, so this differs from `preferences.enabled` until a restart. */
  active: boolean;
  voices: readonly string[];
}

const PREVIEW_VOICES = ['Puck', 'Achird', 'Zephyr', 'Aoede'] as const;
let previewView: VoiceSettingsView = {
  preferences: { enabled: false, talkKeys: 'option_command', voice: null, spokenReplies: true },
  active: false,
  voices: PREVIEW_VOICES,
};

/** The last preferences seen, so a hot path can ask "are replies spoken?" without a round trip. */
let lastSeen: VoicePreferences | null = null;
const listeners = new Set<() => void>();
const remember = (view: VoiceSettingsView): VoiceSettingsView => {
  const changed = lastSeen?.voice !== view.preferences.voice;
  lastSeen = view.preferences;
  if (changed) for (const listener of listeners) listener();
  return view;
};

/** The saved voice, `null` for the default, and for before preferences are first read. */
export const savedVoice = (): string | null => lastSeen?.voice ?? null;

/** Be told when the saved voice changes, so a name shown on screen follows a choice made in Settings. */
export function subscribeSavedVoice(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The saved talk keys, and the default pair until preferences have been read. */
export const savedTalkKeys = (): TalkKeys => lastSeen?.talkKeys ?? 'option_command';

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
