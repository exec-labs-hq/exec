// How the pill's open menu goes away: a click elsewhere, a click outside the window, the list going, the call ending.
import { act } from 'react';
import { expect, test, vi } from 'vitest';
import { native, rich, setupCompanionMenuHarness } from './companion-test-harness.js';
import { MENU_EXIT_MS } from '../../features/voice/runtime/useCompanionMenu.js';

const ui = setupCompanionMenuHarness();
const { mount, fade, press, down, menu, shown } = ui;

test('clicking anywhere else in the pill window closes the menu, but clicking in the menu does not', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  await down(ui.host.querySelector('[role=listbox]') as Element);
  expect(menu()?.getAttribute('data-closing')).toBe('false');
  await down(ui.host.querySelector('[role=status]') as Element);
  expect(menu()?.getAttribute('data-closing')).toBe('true');
  await fade();
  expect(menu()).toBeNull();
  expect(native.calls.at(-1)).toBe('menu 0');
});

test('clicking empty space around the pill closes it too', async () => {
  native.initial = rich;
  await mount();
  await press('agent-picker');
  await down(ui.host.firstElementChild as Element);
  await fade();
  expect(menu()).toBeNull();
});

test('a click outside the window, which only the shell can see, closes it', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  expect(shown()).toBe(true);
  await act(async () => { native.dismiss?.(); });
  await fade();
  expect(menu()).toBeNull();
});

test('a dismiss when nothing is open does nothing', async () => {
  native.initial = rich;
  await mount();
  await act(async () => { native.dismiss?.(); });
  await fade();
  expect(native.calls).toEqual([]);
});

test('a menu whose list is no longer offered closes by itself', async () => {
  native.initial = rich;
  await mount();
  await press('agent-picker');
  expect(shown()).toBe(true);
  await act(async () => { native.push?.({ ...rich, agents: [{ id: 'codex', name: 'Codex' }] }); });
  await fade();
  expect(menu()).toBeNull();
  expect(native.calls.at(-1)).toBe('menu 0');
});

test('hiding the call forgets an open menu without asking the shell, which puts its own window back', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  native.calls = [];
  await act(async () => { native.push?.(null); });
  expect(menu()).toBeNull();
  await fade();
  expect(native.calls).toEqual([]);
});

test('opening again during the fade takes the menu back instead of closing it after', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  await press('destination-picker');
  await act(async () => { await vi.advanceTimersByTimeAsync(MENU_EXIT_MS / 2); });
  await press('destination-picker');
  await fade();
  expect(menu()).not.toBeNull();
  expect(menu()?.getAttribute('data-closing')).toBe('false');
  expect(native.calls.filter((call) => call === 'menu 0')).toEqual([]);
});
