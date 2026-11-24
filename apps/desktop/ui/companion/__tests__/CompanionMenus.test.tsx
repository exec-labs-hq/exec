import { act } from 'react';
import { expect, test } from 'vitest';
import { live, MENU_HEIGHT, native, rich, setupCompanionMenuHarness } from './companion-test-harness.js';
import { MENU_ROOM_PAD } from '../../features/voice/runtime/useCompanionMenu.js';
import type { CompanionState } from '../../platform/tauri/companion.js';

const ui = setupCompanionMenuHarness();
const { mount, fade, click, press, menu, shown, rows, setMenuHeight, notifyResize } = ui;

test('with things to choose, the destination, agent and model are buttons and no menu is open until one is pressed', async () => {
  native.initial = rich;
  await mount();
  for (const id of ['destination-picker', 'agent-picker', 'model-picker']) {
    expect(ui.host.querySelector(`[data-testid=${id}]`)?.getAttribute('aria-expanded')).toBe('false');
  }
  expect(menu()).toBeNull();
  expect(native.calls).toEqual([]);
});

test('pressing one asks which side has room, then makes room for exactly the menu, and only then shows it', async () => {
  native.initial = { ...rich, destination: 'Research', selected: 'personal:research', choices: [
    { id: 'personal:research', name: 'Research', kind: 'bot', appearance: 'blue' },
    { id: 'project:1', name: 'vox', kind: 'project' },
    { id: 'project:2', name: 'api', kind: 'project' },
  ] } satisfies CompanionState;
  await mount();
  await press('destination-picker');
  expect(native.calls).toEqual([`side ${MENU_HEIGHT + MENU_ROOM_PAD}`, `menu ${MENU_HEIGHT + MENU_ROOM_PAD}`]);
  expect(shown()).toBe(true);
  expect(menu()?.style.transitionProperty).toBe('none');
  expect(rows()).toEqual(['Research', 'vox', 'api']);
  expect(ui.host.querySelector('[role=option][aria-selected=true]')?.textContent).toBe('Research');
  expect([...ui.host.querySelectorAll('button')].some(button => button.textContent === 'Create bot')).toBe(true);
  expect(ui.host.querySelector('[data-testid=destination-picker]')?.getAttribute('aria-expanded')).toBe('true');
});

test('the menu stays out of sight until the window has room for it', async () => {
  native.initial = rich;
  let grow: (side: 'above' | 'below') => void = () => undefined;
  native.menu.mockImplementation(() => new Promise((resolve) => { grow = resolve; }));
  await mount();
  await press('destination-picker');
  expect(menu()).not.toBeNull();
  expect(shown()).toBe(false);
  expect(menu()?.className).toContain('invisible');
  await act(async () => { grow('above'); await Promise.resolve(); });
  expect(shown()).toBe(true);
});

test('the pill is laid out for the side before the window grows, so it does not move: bottom when the menu is above, top when below', async () => {
  native.initial = rich;
  let layout = '';
  native.menu.mockImplementation(async () => { layout = ui.host.firstElementChild?.className ?? ''; return 'above'; });
  await mount();
  const root1 = (): string => ui.host.firstElementChild?.className ?? '';
  expect(root1()).toContain('justify-start');
  await press('destination-picker');
  expect(layout).toContain('justify-end');
  expect(menu()?.getAttribute('data-side')).toBe('above');
  expect(menu()?.className).toContain('bottom-full');
  await press('destination-picker');
  await fade();
  native.side.mockResolvedValueOnce('below');
  await press('destination-picker');
  expect(root1()).toContain('justify-start');
  expect(menu()?.getAttribute('data-side')).toBe('below');
  expect(menu()?.className).toContain('top-full');
});

test('pressing the same button again closes it with a fade, and the room is given back after the fade, not before', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  native.calls = [];
  await press('destination-picker');
  expect(menu()?.getAttribute('data-closing')).toBe('true');
  expect(native.calls).toEqual([]);
  await fade();
  expect(menu()).toBeNull();
  expect(native.calls).toEqual(['menu 0']);
});

test('pressing another menu button swaps the menus: only one is ever shown, and it is measured for its own size', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  setMenuHeight(90);
  await press('agent-picker');
  expect(ui.host.querySelectorAll('[data-companion-menu]')).toHaveLength(1);
  expect(ui.host.querySelector('[role=listbox]')?.getAttribute('aria-label')).toBe('Choose coding agent');
  expect(native.calls.at(-1)).toBe(`menu ${90 + MENU_ROOM_PAD}`);
  expect(ui.host.querySelector('[data-testid=destination-picker]')?.getAttribute('aria-expanded')).toBe('false');
  expect(ui.host.querySelector('[data-testid=agent-picker]')?.getAttribute('aria-expanded')).toBe('true');
});

test('each menu hangs from its own side: places from the left, the agent and model from the right', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  expect(menu()?.className).toContain('left-0');
  await press('agent-picker');
  expect(menu()?.className).toContain('right-0');
  await press('model-picker');
  expect(menu()?.className).toContain('right-0');
});

test('the agent menu is the prompt box\'s own list: Chat and Terminal modes, the current one marked, no settings footer', async () => {
  native.initial = {
    ...rich,
    agents: [
      { id: 'codex', name: 'Codex' },
      { id: 'pi', name: 'Pi' },
      { id: 'terminal:curated:antigravity', name: 'Antigravity' },
    ],
  };
  await mount();
  await press('agent-picker');
  const mode = (name: string): Element | undefined =>
    [...ui.host.querySelectorAll('[role=radio]')].find((radio) => radio.textContent === name);
  expect(rows()).toEqual(['CodexSelected', 'Pi']);
  expect(mode('Chat')?.getAttribute('aria-checked')).toBe('true');
  expect(ui.host.textContent).not.toContain('Manage agents');
  await click(mode('Terminal'));
  expect(rows()).toEqual(['Antigravity']);
  await click([...ui.host.querySelectorAll('[role=option]')].find((row) => row.textContent === 'Antigravity'));
  expect(native.choose).toHaveBeenCalledWith('agent', 'terminal:curated:antigravity');
});

test('picking an agent tells the shell, closes the menu like the prompt box does, and gives the room back', async () => {
  native.initial = rich;
  await mount();
  await press('agent-picker');
  await click([...ui.host.querySelectorAll('[role=option]')].find((row) => row.textContent === 'Pi'));
  expect(native.choose).toHaveBeenCalledWith('agent', 'pi');
  await fade();
  expect(menu()).toBeNull();
  expect(native.calls.at(-1)).toBe('menu 0');
});

test('the model button opens the prompt box\'s effort popover first, with the model and effort named and the meter', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  const dialog = ui.host.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('GPT One');
  expect(dialog?.querySelector('[role=slider]')).not.toBeNull();
  expect(ui.host.querySelector('[role=listbox]')).toBeNull();
});

test('the popover\'s heading leads on to the list of models, and picking one tells the shell and closes', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  await click(ui.host.querySelector('[role=dialog] button[title="Choose model"]'));
  expect(rows().join('|')).toContain('GPT One');
  expect(rows().join('|')).toContain('GPT Two');
  expect(ui.host.querySelector('[role=option][aria-selected=true]')?.textContent).toContain('GPT One');
  await click([...ui.host.querySelectorAll('[role=option]')].find((row) => row.textContent?.includes('GPT Two')));
  expect(native.choose).toHaveBeenCalledWith('model', 'm2');
  await fade();
  expect(menu()).toBeNull();
});

test('a model with no effort ladder goes straight to the list of models', async () => {
  native.initial = { ...rich, model: 'm2', effort: undefined };
  await mount();
  await press('model-picker');
  expect(ui.host.querySelector('[role=dialog]')).toBeNull();
  expect(ui.host.querySelector('[role=listbox]')?.getAttribute('aria-label')).toBe('Choose model');
});

test('the model list offers a highlighted back button that returns to effort', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  await click(ui.host.querySelector('[role=dialog] button[title="Choose model"]'));
  const back = [...ui.host.querySelectorAll('[role=listbox] button')].find(button => button.textContent?.includes('Effort'));
  expect(back?.getAttribute('class')).toContain('hover:bg-muted');
  expect(back?.getAttribute('class')).toContain('focus-visible:bg-muted');
  await click(back);
  expect(ui.host.querySelector('[role=slider]')).not.toBeNull();
});

test('picking an effort tells the shell and leaves the menu open, because the meter is still being used', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  const slider = ui.host.querySelector('[role=slider]') as HTMLElement;
  await act(async () => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(native.choose).toHaveBeenCalledWith('effort', 'high');
  expect(menu()?.getAttribute('data-closing')).toBe('false');
});

test('a menu that changes size while open is resized in place, not closed and reopened', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  native.calls = [];
  setMenuHeight(200);
  await click(ui.host.querySelector('[role=dialog] button[title="Choose model"]'));
  await notifyResize();
  expect(native.calls).toEqual([`side ${200 + MENU_ROOM_PAD}`, `menu ${200 + MENU_ROOM_PAD}`]);
  expect(shown()).toBe(true);
});

test('the floating picker offers bot creation before any destinations exist', async () => {
  native.initial = { ...live, choices: [], selected: undefined, destination: 'Choose a bot' };
  await mount();
  expect(ui.host.querySelector('[data-testid=destination-picker]')).not.toBeNull();
  await press('destination-picker');
  expect(rows()).toEqual([]);
  await click([...ui.host.querySelectorAll('button')].find(button => button.textContent === 'Create bot'));
  expect(native.act).toHaveBeenCalledWith('open_bots');
});

test('a single destination still offers bot creation without unnecessary agent or model pickers', async () => {
  native.initial = { ...live, choices: [{ id: 'project:1', name: 'vox', kind: 'project' }], selected: 'project:1', agent: { harnessId: 'codex', harnessName: 'Codex' }, agents: [{ id: 'codex', name: 'Codex' }] } satisfies CompanionState;
  await mount();
  for (const id of ['agent-picker', 'model-picker']) expect(ui.host.querySelector(`[data-testid=${id}]`)).toBeNull();
  expect(ui.host.querySelector('[data-testid=agent-icons]')).not.toBeNull();
  await press('destination-picker');
  expect(rows()).toEqual(['vox']);
  await click([...ui.host.querySelectorAll('button')].find(button => button.textContent === 'Create bot'));
  expect(native.act).toHaveBeenCalledWith('open_bots');
});

test('a model button needs a current model: models without one offer no button', async () => {
  native.initial = { ...rich, model: undefined, effort: undefined };
  await mount();
  expect(ui.host.querySelector('[data-testid=model-picker]')).toBeNull();
});

test('if the shell cannot make room, the menu does not stay half open', async () => {
  native.initial = rich;
  native.menu.mockRejectedValue(new Error('no'));
  await mount();
  await press('destination-picker');
  expect(menu()).toBeNull();
  expect(ui.host.querySelector('[data-testid=destination-picker]')?.getAttribute('aria-expanded')).toBe('false');
});

test('the effort meter follows the pointer at once, before the Console has sent the new rung back', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  const slider = (): HTMLElement => ui.host.querySelector('[role=slider]') as HTMLElement;
  expect(slider().getAttribute('aria-valuenow')).toBe('0');
  await act(async () => { slider().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(slider().getAttribute('aria-valuenow')).toBe('1');
  // The Console later sends the same rung back: nothing jumps.
  await act(async () => { native.push?.({ ...rich, effort: 'high' }); });
  expect(slider().getAttribute('aria-valuenow')).toBe('1');
  // And if it sends another (the effort was changed elsewhere), the meter follows it.
  await act(async () => { native.push?.({ ...rich, effort: 'low' }); });
  expect(slider().getAttribute('aria-valuenow')).toBe('0');
});
