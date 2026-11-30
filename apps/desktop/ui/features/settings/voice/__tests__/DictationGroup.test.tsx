import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { VoicePreferences } from '../../../../platform/tauri/voice-settings.js';
import { DictationGroup } from '../components/DictationGroup.js';
import { dictateKeycaps, languageOptions } from '../model/dictation.js';

const base: VoicePreferences = {
  enabled: true, talkKeys: 'left_option', screenTool: 'pencil', voice: null, spokenReplies: true, wakeWord: false,
  dictation: true, dictateKey: 'left_control', dictationLanguage: null, dictationSounds: true,
};

let host: HTMLDivElement;
let root: Root;
const onChange = vi.fn();

async function show(preferences: VoicePreferences = base): Promise<void> {
  await act(async () => root.render(<DictationGroup preferences={preferences} onChange={onChange} />));
}
const toggle = (label: string): HTMLInputElement =>
  [...host.querySelectorAll<HTMLInputElement>('[role="switch"]')]
    .find((item) => host.querySelector(`label[for="${item.id}"]`)?.textContent === label)!;
const select = (): HTMLSelectElement => host.querySelector<HTMLSelectElement>('select[aria-label="Dictation language"]')!;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  onChange.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('offers automatic language detection first', async () => {
  await show();
  expect(select().value).toBe('');
  expect(select().options[0]?.textContent).toBe('Detect automatically');
});

test('turning dictation off or sounds off reports exactly that change', async () => {
  await show();
  await act(async () => toggle('Dictate anywhere').click());
  await act(async () => toggle('Dictation sounds').click());
  expect(onChange.mock.calls).toEqual([[{ dictation: false }], [{ dictationSounds: false }]]);
});

test('picking a language saves its tag, and picking automatic saves null', async () => {
  await show();
  await act(async () => {
    select().value = 'hi';
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith({ dictationLanguage: 'hi' });
  await show({ ...base, dictationLanguage: 'hi' });
  await act(async () => {
    select().value = '';
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onChange).toHaveBeenLastCalledWith({ dictationLanguage: null });
});

test('with dictation off, its controls are disabled', async () => {
  await show({ ...base, dictation: false });
  expect(select().disabled).toBe(true);
  expect(toggle('Dictation sounds').disabled).toBe(true);
});

test('a saved language that is not on the list stays visible instead of being lost', () => {
  expect(languageOptions('sw').at(-1)).toEqual({ value: 'sw', label: 'sw' });
  expect(languageOptions('hi').filter((option) => option.value === 'hi')).toHaveLength(1);
  expect(dictateKeycaps('right_control')[0]?.name).toBe('right control');
});
