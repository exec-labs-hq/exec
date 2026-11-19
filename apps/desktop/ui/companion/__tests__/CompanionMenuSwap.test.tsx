import { act } from 'react';
import { expect, test } from 'vitest';
import { MENU_HEIGHT, native, rich, setupCompanionMenuHarness } from './companion-test-harness.js';
import { MENU_ROOM_PAD } from '../../features/voice/runtime/useCompanionMenu.js';

const ui = setupCompanionMenuHarness();
const { mount, press, click, menu, shown, setMenuHeight, notifyResize } = ui;

/** What the person can see: the shown menu, not the one waiting out of sight beside it. */
const onScreen = (): ParentNode => ui.host.querySelector('[data-companion-menu].menu-pop') ?? document.createElement('div');
const listLabel = (): string | null | undefined => onScreen().querySelector('[role=listbox]')?.getAttribute('aria-label');
const rowsOnScreen = (): string[] => [...onScreen().querySelectorAll('[role=option]')].map((row) => row.textContent ?? '');
/** Holds the next window change until `release` is called, as the shell does while it moves the window. */
function holdWindow(): { release: () => Promise<void> } {
  let finish: () => void = () => undefined;
  native.menu.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve('above'); }));
  return { release: () => act(async () => { finish(); await Promise.resolve(); }) };
}

test('swapping menus keeps the open one on screen until the next one has its room, then shows only the next', async () => {
  native.initial = {
    ...rich,
    choices: [{ id: 'personal:research', name: 'Research', kind: 'bot' }, ...(rich.choices ?? [])],
  };
  await mount();
  await press('destination-picker');
  const window = holdWindow();
  setMenuHeight(MENU_HEIGHT + 40);
  await press('agent-picker');
  expect(shown()).toBe(true);
  expect(rowsOnScreen()).toEqual(['Research', 'vox', 'api']);
  await window.release();
  expect(ui.host.querySelectorAll('[data-companion-menu]')).toHaveLength(1);
  expect(listLabel()).toBe('Choose coding agent');
  expect(shown()).toBe(true);
});

test('a taller menu gets its room before it replaces the open one, and a shorter one replaces it before the room goes', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  const displayed = (): string => (onScreen().querySelector('[role=dialog]') ? 'effort' : listLabel() === 'Choose coding agent' ? 'agents' : 'places');
  const seen: string[] = [];
  native.menu.mockImplementation(async (extra: number) => {
    seen.push(`${extra} while ${displayed()}`);
    return 'above';
  });
  setMenuHeight(MENU_HEIGHT + 60);
  await press('agent-picker');
  setMenuHeight(MENU_HEIGHT - 60);
  await press('model-picker');
  expect(seen).toEqual([
    `${MENU_HEIGHT + 60 + MENU_ROOM_PAD} while places`,
    `${MENU_HEIGHT - 60 + MENU_ROOM_PAD} while effort`,
  ]);
});

test('the model menu goes on to the list of models without clipping: the window grows first', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  const window = holdWindow();
  setMenuHeight(220);
  await click(ui.host.querySelector('[role=dialog] button[title="Choose model"]'));
  expect(onScreen().querySelector('[role=dialog]')).not.toBeNull();
  expect(onScreen().querySelector('[role=listbox]')).toBeNull();
  await window.release();
  expect(ui.host.querySelector('[role=dialog]')).toBeNull();
  expect(listLabel()).toBe('Choose model');
  expect(shown()).toBe(true);
});

test('opening a menu asks the shell once, even when the browser reports its size as soon as it is watched', async () => {
  native.initial = rich;
  const window = holdWindow();
  await mount();
  await press('destination-picker');
  await notifyResize();
  expect(native.calls).toEqual([`side ${MENU_HEIGHT + MENU_ROOM_PAD}`, `menu ${MENU_HEIGHT + MENU_ROOM_PAD}`]);
  await window.release();
  expect(menu()).not.toBeNull();
});
