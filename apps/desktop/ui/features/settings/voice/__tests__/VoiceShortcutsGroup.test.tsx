import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { VoicePreferences } from '../../../../platform/tauri/voice-settings.js';
import { VoiceShortcutsGroup } from '../components/VoiceShortcutsGroup.js';

const base: VoicePreferences = {
  enabled: true, talkKeys: 'left_option', screenTool: 'pencil', voice: null, spokenReplies: true, wakeWord: false,
  dictation: true, dictateKey: 'left_control', dictationLanguage: null, dictationSounds: true,
};

let host: HTMLDivElement;
let root: Root;
const onChange = vi.fn();

const show = (preferences: VoicePreferences = base) => act(async () => root.render(<VoiceShortcutsGroup preferences={preferences} onChange={onChange} />));
const rows = () => [...host.querySelectorAll('[data-settings-row], li, div')].map((item) => item.textContent);
const change = (index: number) => [...host.querySelectorAll('button')].filter((item) => item.textContent === 'Change')[index]!;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  onChange.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('lists Push to talk and Dictation side by side, each with its own key', async () => {
  await show();
  expect(host.textContent).toContain('Push to talk');
  expect(host.textContent).toContain('Dictation');
  expect(host.textContent).toContain('left control');
  expect(rows().length).toBeGreaterThan(0);
});

test('changing the dictation key saves only that key', async () => {
  await show();
  await act(async () => change(1).click());
  const right = [...host.querySelectorAll('[role="radio"]')].find((item) => item.textContent === 'Right Control') as HTMLElement;
  await act(async () => right.click());
  expect(onChange).toHaveBeenCalledWith({ dictateKey: 'right_control' });
});

test('changing the talk key saves only that key', async () => {
  await show();
  await act(async () => change(0).click());
  const right = [...host.querySelectorAll('[role="radio"]')].find((item) => item.textContent === 'Right Option') as HTMLElement;
  await act(async () => right.click());
  expect(onChange).toHaveBeenCalledWith({ talkKeys: 'right_option' });
});

test('with dictation off, its key cannot be changed', async () => {
  await show({ ...base, dictation: false });
  expect(change(1).disabled).toBe(true);
  expect(change(0).disabled).toBe(false);
});

test('changing the screen tool saves the selection without changing the talk shortcut', async () => {
  await show();
  const area = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((item) => item.textContent === 'Select Area')!;
  await act(async () => area.click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ screenTool: 'area' });
  await show({ ...base, screenTool: 'area' });
  expect(area.getAttribute('aria-checked')).toBe('true');
});

test('screen tool fieldset disables with pointer-events-none and opacity-50 when voice or spokenReplies is off', async () => {
  await show({ ...base, spokenReplies: false });
  const fieldset = host.querySelector('fieldset')!;
  expect(fieldset.disabled).toBe(true);
  expect(fieldset.className).toContain('disabled:pointer-events-none');
  expect(fieldset.className).toContain('disabled:opacity-50');

  await show({ ...base, enabled: false, spokenReplies: true });
  expect(host.querySelector('fieldset')!.disabled).toBe(true);
});
