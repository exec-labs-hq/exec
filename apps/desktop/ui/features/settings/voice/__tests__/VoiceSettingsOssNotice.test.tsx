import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setOssModeForTests } from '../../../../platform/oss/oss-mode.js';
import { VoiceSettingsPage } from '../VoiceSettingsPage.js';

const mocks = vi.hoisted(() => ({
  ossProviders: { status: null as unknown },
  get: vi.fn(),
}));
vi.mock('../../../../platform/tauri/voice-settings.js', () => ({
  voiceSettingsGet: mocks.get,
  voiceSettingsSet: vi.fn(),
  voicePreview: vi.fn(),
}));
vi.mock('../../../../platform/tauri/permissions.js', () => ({
  permissionStatus: vi.fn(async () => ({ platform: 'macos', accessibility: 'granted', screenRecording: 'granted', microphone: 'granted', inputMonitoring: 'not_granted' })),
  requestPermissionSetup: vi.fn(),
}));
vi.mock('../../../../platform/oss/useOssProviders.js', () => ({ useOssProviders: () => ({ status: mocks.ossProviders.status, loading: false, saving: false, error: null, refresh: vi.fn(), save: vi.fn() }) }));
vi.mock('../../../../platform/tauri/app.js', () => ({ restartExec: vi.fn(async () => undefined) }));
vi.mock('../../../../components/hooks/index.js', () => ({ useCoreEvent: () => undefined }));

const prefs = { enabled: true, talkKeys: 'left_option', screenTool: 'pencil', voice: null, spokenReplies: true, wakeWord: false, dictation: true, dictateKey: 'left_control', dictationLanguage: null, dictationSounds: true };

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const text = () => host.textContent ?? '';

beforeEach(() => {
  window.localStorage.clear();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.get.mockResolvedValue({ preferences: prefs, active: true, voices: ['Puck'], wakeStatus: 'unsupported' });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});
async function open() {
  await act(async () => root.render(<VoiceSettingsPage />));
  await settle();
}

test('self-hosted without a Gemini key explains which features need which provider key', async () => {
  setOssModeForTests(true);
  mocks.ossProviders.status = {
    ossMode: true,
    gemini: { configured: false, maskedHint: null, source: 'none' },
    openrouter: { configured: true, maskedHint: '****9911', source: 'saved' },
  };
  const openKey = vi.fn();
  try {
    await act(async () => root.render(<VoiceSettingsPage onOpenKey={openKey} />));
    await settle();
    expect(text()).toContain('Gemini API key required');
    expect(text()).toContain('Live voice calls and voice previews use your Gemini API key.');
    expect(text()).toContain('Audio is sent to OpenRouter when you release the dictation shortcut.');
    const configure = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Add Gemini key');
    await click(configure);
    expect(openKey).toHaveBeenCalledExactlyOnceWith('gemini');
  } finally {
    setOssModeForTests(null);
    mocks.ossProviders.status = null;
  }
});

test('with a Gemini key, or in the commercial build, the key notice is absent', async () => {
  setOssModeForTests(true);
  mocks.ossProviders.status = {
    ossMode: true,
    gemini: { configured: true, maskedHint: '****7f9a', source: 'saved' },
    openrouter: { configured: false, maskedHint: null, source: 'none' },
  };
  try {
    await open();
    expect(text()).not.toContain('Gemini API key required');
    expect(text()).toContain('Audio is sent to Google as you speak.');
    setOssModeForTests(false);
    mocks.ossProviders.status = { ossMode: false, gemini: { configured: false, maskedHint: null, source: 'none' }, openrouter: { configured: false, maskedHint: null, source: 'none' } };
    await act(async () => root.render(<VoiceSettingsPage />));
    await settle();
    expect(text()).not.toContain('Gemini API key required');
    expect(text()).not.toContain('Dictation provider');
  } finally {
    setOssModeForTests(null);
    mocks.ossProviders.status = null;
  }
});

test('without either key, dictation offers to configure OpenRouter', async () => {
  setOssModeForTests(true);
  mocks.ossProviders.status = {
    ossMode: true,
    gemini: { configured: false, maskedHint: null, source: 'none' },
    openrouter: { configured: false, maskedHint: null, source: 'none' },
  };
  const openKey = vi.fn();
  try {
    await act(async () => root.render(<VoiceSettingsPage onOpenKey={openKey} />));
    expect(text()).toContain('Add an OpenRouter or Gemini API key to use dictation.');
    await click([...host.querySelectorAll('button')].find((item) => item.textContent === 'Add OpenRouter key'));
    expect(openKey).toHaveBeenCalledExactlyOnceWith('openrouter');
  } finally {
    setOssModeForTests(null);
    mocks.ossProviders.status = null;
  }
});

test('a saved key the local API has not confirmed is shown as applying, then as plain', async () => {
  setOssModeForTests(true);
  const status = (dictationSyncing: boolean) => ({
    ossMode: true,
    dictationSyncing,
    gemini: { configured: false, maskedHint: null, source: 'none' },
    openrouter: { configured: true, maskedHint: '****9911', source: 'saved' },
  });
  try {
    mocks.ossProviders.status = status(true);
    await open();
    expect(text()).toContain('Applying');
    expect(text()).toContain('Exec is still applying your new key.');
    mocks.ossProviders.status = status(false);
    await open();
    expect(text()).not.toContain('Applying');
  } finally {
    setOssModeForTests(null);
    mocks.ossProviders.status = null;
  }
});
