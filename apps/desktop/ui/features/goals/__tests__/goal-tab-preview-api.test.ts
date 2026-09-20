import { expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: true }));

import { goalTabGet, goalTabReadJournal } from '../api/goal-tab.js';

test('browser preview never invokes Goal commands', async () => {
  await expect(goalTabGet('goal_1')).rejects.toThrow('browser preview');
  await expect(goalTabReadJournal('run_1')).rejects.toThrow('browser preview');
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});
