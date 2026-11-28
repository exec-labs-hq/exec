import { describe, expect, it, vi } from 'vitest';

import type { SidebarShortcuts } from '../../model.js';
import { buildAccountActions } from '../account-actions.js';

function shortcuts(overrides: Partial<SidebarShortcuts> = {}): SidebarShortcuts {
  return {
    inboxActive: false,
    onOpenInbox: vi.fn(),
    onOpenUsage: vi.fn(),
    themeMode: 'dark',
    onToggleTheme: vi.fn(),
    keepAwake: { supported: true, mode: 'auto', onChange: vi.fn() },
    ...overrides,
  };
}

const build = (value: SidebarShortcuts | undefined, onOpenSettings: (() => void) | undefined = () => undefined) =>
  buildAccountActions({ shortcuts: value, onOpenSettings });

describe('buildAccountActions', () => {
  it('offers only Settings without app shortcuts', () => {
    expect(build(undefined).map((action) => action.id)).toEqual(['settings']);
  });

  it('leaves Settings out when the caller cannot open it', () => {
    expect(buildAccountActions({ shortcuts: undefined, onOpenSettings: undefined }).map((action) => action.id)).toEqual([]);
  });

  it('orders destinations, then preferences', () => {
    const actions = build(shortcuts());
    expect(actions.map((action) => [action.id, action.group])).toEqual([
      ['settings', 'go'],
      ['usage', 'go'],
      ['theme', 'preferences'],
      ['keep-awake', 'preferences'],
    ]);
  });

  it('has no Start voice action', () => {
    expect(build(shortcuts()).some((action) => action.label === 'Start voice' || action.id === ('voice' as string))).toBe(false);
  });

  it('reads dark mode as a switch that stays open', () => {
    const toggle = vi.fn();
    const dark = build(shortcuts({ themeMode: 'dark', onToggleTheme: toggle })).find((action) => action.id === 'theme')!;
    const light = build(shortcuts({ themeMode: 'light' })).find((action) => action.id === 'theme')!;
    expect([dark.role, dark.checked, dark.keepOpen]).toEqual(['menuitemcheckbox', true, true]);
    expect(light.checked).toBe(false);
    dark.run();
    expect(toggle).toHaveBeenCalledOnce();
  });

  it('cycles keep awake through On, Agent, Off and hides it where the host cannot hold the computer', () => {
    const onChange = vi.fn();
    const action = build(shortcuts({ keepAwake: { supported: true, mode: 'auto', onChange } })).find((item) => item.id === 'keep-awake')!;
    expect([action.value, action.keepOpen]).toEqual(['Agent', true]);
    action.run();
    expect(onChange).toHaveBeenCalledWith('off');
    expect(build(shortcuts({ keepAwake: { supported: false, mode: 'auto', onChange } })).some((item) => item.id === 'keep-awake')).toBe(false);
  });

  it('closes the menu for destinations and keeps it open only for preferences', () => {
    const actions = build(shortcuts());
    expect(actions.filter((action) => action.keepOpen).map((action) => action.id)).toEqual(['theme', 'keep-awake']);
  });

  it('keeps pure model actions free of UI icon components and reflects active keep-awake state', () => {
    const actions = build(shortcuts({ keepAwake: { supported: true, mode: 'auto', active: true, onChange: vi.fn() } }));
    expect(actions.some((action) => 'icon' in action)).toBe(false);
    expect(actions.find((action) => action.id === 'keep-awake')?.value).toBe('Agent (active)');
    const failedHold = build(shortcuts({ keepAwake: { supported: true, mode: 'on', active: false, onChange: vi.fn() } }));
    expect(failedHold.find((action) => action.id === 'keep-awake')?.value).toBe('Off');
  });
});
