import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { setOssModeForTests } from '../../../../../platform/oss/oss-mode.js';
import type { OssProvidersStatus } from '../../../../../platform/oss/oss-providers.js';
import { GeneralSettingsPage } from '../../GeneralSettingsPage.js';
import { OssProvidersSettingsGroup } from '../OssProvidersSettingsGroup.js';

const mocks = vi.hoisted(() => ({
  ossProvidersGet: vi.fn(),
  ossProvidersSave: vi.fn(),
  onOssProvidersChanged: vi.fn(),
}));

vi.mock('@clerk/react', () => ({
  useClerk: () => ({ openUserProfile: vi.fn(), signOut: vi.fn() }),
  useUser: () => ({
    isLoaded: true,
    isSignedIn: true,
    user: {
      fullName: 'Ada Lovelace',
      primaryEmailAddress: { emailAddress: 'ada@exec.example', verification: { status: 'verified' } },
    },
  }),
}));

vi.mock('../../../../../platform/oss/oss-providers.js', () => ({
  ossProvidersGet: mocks.ossProvidersGet,
  ossProvidersSave: mocks.ossProvidersSave,
  onOssProvidersChanged: mocks.onOssProvidersChanged,
}));

const UNCONFIGURED_STATUS: OssProvidersStatus = {
  ossMode: true,
  gemini: { configured: false, maskedHint: null, source: 'none' },
  openrouter: { configured: false, maskedHint: null, source: 'none' },
};

let host: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The confirmation dialog is portaled out of the host, so search the whole document. */
function dialogButton(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
    (item) => item.textContent?.trim() === label,
  );
}

function buttonByAriaLabel(label: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
    (item) => item.getAttribute('aria-label') === label,
  );
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setOssModeForTests(true);
  mocks.onOssProvidersChanged.mockResolvedValue(() => undefined);
  mocks.ossProvidersGet.mockResolvedValue(UNCONFIGURED_STATUS);
});

afterEach(async () => {
  setOssModeForTests(null);
  await act(async () => root.unmount());
  host.remove();
  document.querySelectorAll('[data-exec-toast]').forEach((node) => node.remove());
  vi.resetAllMocks();
});

test('GeneralSettingsPage renders AccountSettingsGroup and not OssProvidersSettingsGroup in Commercial mode', async () => {
  setOssModeForTests(false);
  await act(async () => root.render(<GeneralSettingsPage />));

  expect(host.textContent).toContain('Your account and appearance.');
  expect(host.textContent).toContain('Ada Lovelace');
  expect(host.textContent).toContain('Manage account');
  expect(host.textContent).toContain('Appearance');
  expect(host.textContent).not.toContain('API keys');
  expect(host.textContent).not.toContain('Google Gemini');
  expect(host.textContent).not.toContain('OpenRouter');
  expect(mocks.ossProvidersGet).not.toHaveBeenCalled();
});

test('GeneralSettingsPage renders loading skeleton in OSS mode before status resolves and omits AccountSettingsGroup', async () => {
  const { promise, resolve: resolveStatus } = Promise.withResolvers<OssProvidersStatus>();
  mocks.ossProvidersGet.mockReturnValue(promise);

  await act(async () => root.render(<GeneralSettingsPage />));

  expect(host.textContent).toContain('Your API keys and appearance.');
  expect(host.textContent).not.toContain('Manage account');
  expect(host.querySelector('#general-oss-keys-heading')?.textContent).toBe('API keys');
  expect(host.querySelector('#oss-provider-key-gemini')).toBeNull();
  expect(host.querySelector('#oss-provider-key-openrouter')).toBeNull();

  await act(async () => {
    resolveStatus(UNCONFIGURED_STATUS);
  });

  expect(host.querySelector('#oss-provider-key-gemini')).not.toBeNull();
  expect(host.querySelector('#oss-provider-key-openrouter')).not.toBeNull();
});

test('renders unconfigured state with neutral pills, placeholders, disabled Save, and no Remove buttons', async () => {
  await act(async () => root.render(<OssProvidersSettingsGroup />));

  const geminiInput = host.querySelector<HTMLInputElement>('#oss-provider-key-gemini')!;
  const openrouterInput = host.querySelector<HTMLInputElement>('#oss-provider-key-openrouter')!;

  expect(geminiInput.placeholder).toBe('AIza...');
  expect(openrouterInput.placeholder).toBe('sk-or-v1-...');
  expect(host.textContent).toContain('Google Gemini');
  expect(host.textContent).toContain('OpenRouter');
  expect(Array.from(host.querySelectorAll('span')).filter((el) => el.textContent === 'Not configured')).toHaveLength(2);
  expect(buttonByAriaLabel('Save Google Gemini API key')?.disabled).toBe(true);
  expect(buttonByAriaLabel('Save OpenRouter API key')?.disabled).toBe(true);
  expect(buttonByAriaLabel('Remove Google Gemini API key')).toBeUndefined();
  expect(buttonByAriaLabel('Remove OpenRouter API key')).toBeUndefined();
});

test('renders configured .env and saved masked hints with source labels and replacement placeholders', async () => {
  mocks.ossProvidersGet.mockResolvedValue({
    ossMode: true,
    gemini: { configured: true, maskedHint: '****1234', source: 'env' },
    openrouter: { configured: true, maskedHint: '****9876', source: 'saved' },
  });

  await act(async () => root.render(<OssProvidersSettingsGroup />));

  expect(host.textContent).toContain('Configured ****1234');
  expect(host.textContent).toContain('Loaded from .env');
  expect(host.textContent).toContain('Configured ****9876');
  expect(host.textContent).toContain('Saved on this Mac');
  expect(host.querySelector<HTMLInputElement>('#oss-provider-key-gemini')?.placeholder).toBe(
    'Enter a new Gemini API key to replace',
  );
  expect(host.querySelector<HTMLInputElement>('#oss-provider-key-openrouter')?.placeholder).toBe(
    'Enter a new OpenRouter API key to replace',
  );
  expect(buttonByAriaLabel('Remove Google Gemini API key')).toBeDefined();
  expect(buttonByAriaLabel('Remove OpenRouter API key')).toBeDefined();
});

test('marks only the key dictation uses, and says when it is still being applied', async () => {
  const both = { gemini: { configured: true, maskedHint: '****1234', source: 'saved' }, openrouter: { configured: true, maskedHint: '****9876', source: 'saved' } };
  mocks.ossProvidersGet.mockResolvedValue({ ossMode: true, dictationSyncing: false, ...both });
  await act(async () => root.render(<OssProvidersSettingsGroup />));
  expect(host.textContent?.match(/Used for dictation/g)).toHaveLength(1);
  expect(host.textContent).not.toContain('Applying for dictation');

  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.ossProvidersGet.mockResolvedValue({ ossMode: true, revision: 2, dictationSyncing: true, ...both, gemini: { configured: false, maskedHint: null, source: 'none' } });
  await act(async () => root.render(<OssProvidersSettingsGroup />));
  expect(host.textContent).toContain('Applying for dictation');
  expect(host.textContent).not.toContain('Used for dictation');
});

test('saves Gemini and OpenRouter keys independently, trims drafts, clears input, and shows Saved feedback', async () => {
  mocks.ossProvidersSave
    .mockResolvedValueOnce({
      ossMode: true,
      gemini: { configured: true, maskedHint: '****1234', source: 'saved' },
      openrouter: { configured: false, maskedHint: null, source: 'none' },
    })
    .mockResolvedValueOnce({
      ossMode: true,
      gemini: { configured: true, maskedHint: '****1234', source: 'saved' },
      openrouter: { configured: true, maskedHint: '****9876', source: 'saved' },
    });

  await act(async () => root.render(<OssProvidersSettingsGroup />));

  const geminiInput = host.querySelector<HTMLInputElement>('#oss-provider-key-gemini')!;
  const openrouterInput = host.querySelector<HTMLInputElement>('#oss-provider-key-openrouter')!;

  await act(async () => setInputValue(geminiInput, '  AIzaSyKey1234  '));
  expect(buttonByAriaLabel('Save Google Gemini API key')?.disabled).toBe(false);
  expect(buttonByAriaLabel('Save OpenRouter API key')?.disabled).toBe(true);

  await act(async () => buttonByAriaLabel('Save Google Gemini API key')?.click());

  expect(mocks.ossProvidersSave).toHaveBeenNthCalledWith(1, { geminiApiKey: 'AIzaSyKey1234' });
  expect(geminiInput.value).toBe('');
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Saved');
  expect(host.textContent).toContain('Configured ****1234');
  expect(host.textContent).toContain('Not configured');

  await act(async () => setInputValue(openrouterInput, 'sk-or-v1-secret9876'));
  await act(async () => buttonByAriaLabel('Save OpenRouter API key')?.click());

  expect(mocks.ossProvidersSave).toHaveBeenNthCalledWith(2, { openrouterApiKey: 'sk-or-v1-secret9876' });
  expect(openrouterInput.value).toBe('');
  expect(host.textContent).toContain('Configured ****9876');
});

test('Show and Hide buttons toggle password visibility independently per provider', async () => {
  await act(async () => root.render(<OssProvidersSettingsGroup />));

  const geminiInput = host.querySelector<HTMLInputElement>('#oss-provider-key-gemini')!;
  const openrouterInput = host.querySelector<HTMLInputElement>('#oss-provider-key-openrouter')!;

  expect(geminiInput.type).toBe('password');
  expect(openrouterInput.type).toBe('password');

  await act(async () => buttonByAriaLabel('Show Google Gemini API key')?.click());
  expect(geminiInput.type).toBe('text');
  expect(openrouterInput.type).toBe('password');
  expect(buttonByAriaLabel('Hide Google Gemini API key')?.getAttribute('aria-pressed')).toBeNull();

  await act(async () => buttonByAriaLabel('Hide Google Gemini API key')?.click());
  expect(geminiInput.type).toBe('password');

  await act(async () => buttonByAriaLabel('Show OpenRouter API key')?.click());
  expect(openrouterInput.type).toBe('text');
});

test('removing an existing key sends null for that provider and updates status', async () => {
  mocks.ossProvidersGet.mockResolvedValue({
    ossMode: true,
    gemini: { configured: true, maskedHint: '****1234', source: 'saved' },
    openrouter: { configured: true, maskedHint: '****9876', source: 'saved' },
  });
  mocks.ossProvidersSave.mockResolvedValueOnce({
    ossMode: true,
    gemini: { configured: true, maskedHint: '****1234', source: 'saved' },
    openrouter: { configured: false, maskedHint: null, source: 'none' },
  });

  await act(async () => root.render(<OssProvidersSettingsGroup />));

  await act(async () => buttonByAriaLabel('Remove OpenRouter API key')?.click());
  // Nothing is removed until the person confirms, and the dialog says what stops.
  expect(mocks.ossProvidersSave).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Remove your OpenRouter API key?');
  expect(document.body.textContent).toContain('Memory curation and Studio generation will stop.');
  expect(document.body.textContent).toContain('Dictation will continue using Gemini.');
  await act(async () => dialogButton('Remove key')?.click());

  expect(mocks.ossProvidersSave).toHaveBeenCalledWith({ openrouterApiKey: null });
  expect(host.textContent).toContain('Configured ****1234');
  expect(host.textContent).toContain('Not configured');
  expect(buttonByAriaLabel('Remove OpenRouter API key')).toBeUndefined();
});

test('cancelling the remove confirmation keeps the key and saves nothing', async () => {
  mocks.ossProvidersGet.mockResolvedValue({
    ossMode: true,
    gemini: { configured: true, maskedHint: '****1234', source: 'saved' },
    openrouter: { configured: false, maskedHint: null, source: 'none' },
  });
  await act(async () => root.render(<OssProvidersSettingsGroup />));

  await act(async () => buttonByAriaLabel('Remove Google Gemini API key')?.click());
  expect(document.body.textContent).toContain('Live voice calls and voice previews will stop.');
  expect(document.body.textContent).toContain('Dictation will also stop.');
  await act(async () => dialogButton('Keep key')?.click());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });

  expect(mocks.ossProvidersSave).not.toHaveBeenCalled();
  const dialog = document.querySelector('dialog');
  expect(dialog === null || !dialog.open, 'the confirmation closes').toBe(true);
  expect(buttonByAriaLabel('Remove Google Gemini API key')).toBeDefined();
});

test('the provider rows describe capability and focus the requested key after loading', async () => {
  await act(async () => root.render(<OssProvidersSettingsGroup focusProvider="gemini" />));
  expect(host.textContent).toContain('Optional. Enables live voice calls, voice previews, and streaming dictation.');
  expect(host.textContent).toContain('When OpenRouter is your only key, Exec also uses it for dictation.');
  expect(document.activeElement?.id).toBe('oss-provider-key-gemini');
});

test('projects friendly SettingsError toast and preserves draft when saving fails', async () => {
  mocks.ossProvidersSave.mockRejectedValueOnce({ code: 'invalid_api_key' });
  await act(async () => root.render(<OssProvidersSettingsGroup />));

  const geminiInput = host.querySelector<HTMLInputElement>('#oss-provider-key-gemini')!;
  await act(async () => setInputValue(geminiInput, 'bad-key'));
  await act(async () => buttonByAriaLabel('Save Google Gemini API key')?.click());

  expect(geminiInput.value).toBe('bad-key');
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
    'Enter an API key of up to 512 bytes',
  );
});
