import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SettingsOverlay } from '../SettingsOverlay.js';

vi.mock('../SettingsNavigation.js', () => ({ SettingsNavigation: () => null }));
vi.mock('../SettingsSectionContent.js', () => ({ SettingsSectionContent: () => null }));

let host: HTMLDivElement;
let root: Root;
let modal: HTMLElement;
const close = vi.fn();

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  close.mockClear();
  await act(async () => root.render(<SettingsOverlay activeTab="general" onTabChange={vi.fn()} onClose={close} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  modal?.remove();
  vi.restoreAllMocks();
});

const escape = async () => act(async () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
});

test('closed native dialogs retained in the DOM do not prevent Settings Escape', async () => {
  modal = document.createElement('dialog');
  modal.setAttribute('role', 'alertdialog');
  document.body.append(modal);
  await escape();
  expect(close).toHaveBeenCalledOnce();
});

test('an open native dialog owns Escape before Settings', async () => {
  modal = document.createElement('dialog');
  modal.setAttribute('open', '');
  document.body.append(modal);
  await escape();
  expect(close).not.toHaveBeenCalled();
});

test.each(['visible', 'hidden', 'display-none'] as const)('only a visible custom modal owns Escape (%s)', async (visibility) => {
  modal = document.createElement('div');
  modal.setAttribute('role', 'dialog');
  vi.spyOn(modal, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 100)] as unknown as DOMRectList);
  if (visibility === 'hidden') modal.style.visibility = 'hidden';
  if (visibility === 'display-none') modal.style.display = 'none';
  document.body.append(modal);
  await escape();
  expect(close).toHaveBeenCalledTimes(visibility === 'visible' ? 0 : 1);
});
