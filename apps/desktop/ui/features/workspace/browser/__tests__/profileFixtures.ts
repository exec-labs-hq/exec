import { vi } from 'vitest';

import type { BrowserProfile, BrowserProfiles } from '../../../../platform/tauri/browser-profiles.js';
import type { BrowserProfilesController } from '../runtime/useBrowserProfiles.js';

export const ADA: BrowserProfile = {
  id: 'default',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  picture: 'data:image/png;base64,AA==',
  chromeFolder: 'Profile 1',
  createdMs: 1,
  syncedMs: 2,
};

export const WORK: BrowserProfile = {
  id: '0f0e0d0c0b0a09080706050403020100',
  name: 'Profile 2',
  email: null,
  picture: null,
  chromeFolder: null,
  createdMs: 3,
  syncedMs: null,
};

export const TWO_PROFILES: BrowserProfiles = { activeId: ADA.id, profiles: [ADA, WORK], canAdd: true };

/** A controller with no profiles loaded yet and succeeding actions. */
export function profileController(overrides: Partial<BrowserProfilesController> = {}): BrowserProfilesController {
  return {
    profiles: null,
    active: null,
    pending: null,
    error: null,
    lastSync: null,
    switchTo: vi.fn(() => Promise.resolve(true)),
    create: vi.fn(() => Promise.resolve(true)),
    sync: vi.fn(() => Promise.resolve(true)),
    remove: vi.fn(() => Promise.resolve(true)),
    ...overrides,
  };
}
