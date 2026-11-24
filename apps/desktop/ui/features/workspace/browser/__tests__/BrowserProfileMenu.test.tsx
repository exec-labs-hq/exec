import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { BrowserProfileBadge } from '../components/BrowserProfileBadge.js';
import { BrowserProfileMenuSection } from '../components/BrowserProfileMenuSection.js';
import type { BrowserProfilesController } from '../runtime/useBrowserProfiles.js';
import { ADA, TWO_PROFILES, WORK, profileController } from './profileFixtures.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function item(text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes(text));
  if (!found) throw new Error(`no item "${text}"`);
  return found;
}

async function renderMenu(controller: BrowserProfilesController, onClose = vi.fn()): Promise<typeof onClose> {
  await act(async () => root.render(
    <BrowserProfileMenuSection controller={controller} onClose={onClose} onImport={vi.fn()} />,
  ));
  return onClose;
}

test('the badge shows the profile in use and opens the menu', async () => {
  const onClick = vi.fn();
  await act(async () => root.render(<BrowserProfileBadge profile={null} expanded={false} onClick={onClick} />));
  expect(host.querySelector('button')).toBeNull();

  await act(async () => root.render(<BrowserProfileBadge profile={ADA} expanded={false} onClick={onClick} />));
  const badge = host.querySelector('button');
  expect(badge?.getAttribute('aria-label')).toBe('Browser profile: Ada Lovelace (ada@example.com)');
  expect(host.querySelector('img')?.getAttribute('src')).toBe(ADA.picture);
  await act(async () => badge?.click());
  expect(onClick).toHaveBeenCalledTimes(1);
});

test('lists every profile with the one in use checked, and switching closes only once it worked', async () => {
  const switchTo = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const onClose = await renderMenu(profileController({ profiles: TWO_PROFILES, active: ADA, switchTo }));

  const radios = [...host.querySelectorAll('[role="menuitemradio"]')];
  expect(radios.map((radio) => [radio.textContent, radio.getAttribute('aria-checked')]))
    .toEqual([['Ada Lovelace', 'true'], ['Profile 2', 'false']]);

  await act(async () => item('Profile 2').click());
  expect(switchTo).toHaveBeenCalledWith(WORK.id);
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => item('Profile 2').click());
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('sync is offered for a linked profile and keeps the menu open', async () => {
  const sync = vi.fn(() => Promise.resolve(true));
  const onClose = await renderMenu(profileController({ profiles: TWO_PROFILES, active: ADA, sync }));

  await act(async () => item('Sync with Chrome').click());

  expect(sync).toHaveBeenCalledWith(ADA.id);
  expect(onClose).not.toHaveBeenCalled();
  expect(item('Add profile')).toBeTruthy();
});

test('an unlinked profile offers no sync, and a failure is shown in the menu', async () => {
  await renderMenu(profileController({
    profiles: { ...TWO_PROFILES, activeId: WORK.id, canAdd: false },
    active: WORK,
    error: 'Could not switch profiles. Try again.',
  }));

  expect(host.textContent).not.toContain('Sync with Chrome');
  expect(host.textContent).not.toContain('Add profile');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Could not switch profiles. Try again.');
});
