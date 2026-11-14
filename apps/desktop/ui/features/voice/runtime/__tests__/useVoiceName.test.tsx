// Every sound uses Baymax's identity on the talk button and call.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { VoiceSettingsView } from '../../../../platform/tauri/voice-settings.js';
import { useVoiceName } from '../useVoiceName.js';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invoke }));
vi.mock('../../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));

const view = (voice: string | null): VoiceSettingsView => ({
  preferences: { enabled: true, talkKeys: 'option_command', voice, spokenReplies: true }, active: true, voices: ['Puck', 'Achird'],
});
let root: Root;
let shown = '';
function Probe(): null {
  shown = useVoiceName().labels.talk;
  return null;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement('div'));
  const { voiceSettingsSet } = await import('../../../../platform/tauri/voice-settings.js');
  mocks.invoke.mockImplementation(async (_name: string, args: { preferences: VoiceSettingsView['preferences'] }) => view(args.preferences.voice));
  await voiceSettingsSet({ ...view(null).preferences, voice: null });
});
afterEach(async () => { await act(async () => root.unmount()); });

test('Baymax keeps the same name when a different voice variant is saved', async () => {
  await act(async () => root.render(<Probe />));
  expect(shown).toBe('Talk to Baymax');
  const { voiceSettingsSet } = await import('../../../../platform/tauri/voice-settings.js');
  await act(async () => { await voiceSettingsSet({ ...view('Achird').preferences }); });
  expect(shown).toBe('Talk to Baymax');
  await act(async () => { await voiceSettingsSet({ ...view(null).preferences }); });
  expect(shown).toBe('Talk to Baymax');
});
