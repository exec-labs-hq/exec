import { expect, test } from 'vitest';
import { MENU_HEIGHT, native, rich, setupCompanionMenuHarness } from './companion-test-harness.js';
import { MENU_ROOM_PAD } from '../../features/voice/runtime/useCompanionMenu.js';

const { mount, settle, fade, press, menu, shown } = setupCompanionMenuHarness();
test('pressing the button again while the menu fades out brings it back at once, without hiding it to measure again', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  expect(shown()).toBe(true);
  native.calls = [];
  await press('model-picker');
  expect(menu()?.getAttribute('data-closing')).toBe('true');
  await press('model-picker');
  expect(shown()).toBe(true);
  expect(menu()?.getAttribute('data-closing')).toBe('false');
  await fade();
  // The window was never given back, so it is not asked again either.
  expect(native.calls).toEqual([]);
  expect(shown()).toBe(true);
});

test('pressing the button again while the window is already shrinking measures the menu again instead of leaving it invisible', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  let finish: (() => void) | undefined;
  native.menu.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve('above'); }));
  await press('model-picker');
  await fade();
  expect(native.calls.at(-1)).toBe('menu 0');
  await press('model-picker');
  finish?.();
  await settle();
  expect(shown()).toBe(true);
  expect(native.calls.at(-1)).toBe(`menu ${MENU_HEIGHT + MENU_ROOM_PAD}`);
});
