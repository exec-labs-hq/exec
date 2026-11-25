import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MicGlyph, MusicGlyph } from '../../../../components/icons/index.js';
import { SettingsTabs } from '../components/SettingsTabs.js';

const OPTIONS = [
  { value: 'music', label: 'Music', icon: MusicGlyph },
  { value: 'voice', label: 'Voice', icon: MicGlyph },
  { value: 'sfx', label: 'Sound effects', icon: MicGlyph },
] as const;

let host: HTMLDivElement;
let root: Root;
const onChange = vi.fn();

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  onChange.mockClear();
});

const render = (value: 'music' | 'voice' | 'sfx' = 'voice') =>
  act(async () => root.render(
    <SettingsTabs value={value} options={OPTIONS} onChange={onChange} ariaLabel="Kinds" idPrefix="kinds" />,
  ));
const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const press = (tab: HTMLElement, key: string) =>
  act(async () => { tab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });

describe('SettingsTabs', () => {
  it('shows one selected tab with an icon, tied to the panel the page renders', async () => {
    await render();
    expect(host.querySelector('[role="tablist"]')?.getAttribute('aria-label')).toBe('Kinds');
    expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
    expect(tabs()[1]!.id).toBe('kinds-tab-voice');
    expect(tabs()[1]!.getAttribute('aria-controls')).toBe('kinds-panel');
    expect(tabs().every((tab) => tab.querySelector('svg'))).toBe(true);
  });

  it('selects on click and moves with the arrow keys, wrapping at both ends, Home and End', async () => {
    await render();
    await act(async () => tabs()[0]!.click());
    expect(onChange).toHaveBeenLastCalledWith('music');

    await press(tabs()[1]!, 'ArrowRight');
    expect(onChange).toHaveBeenLastCalledWith('sfx');
    await press(tabs()[2]!, 'ArrowRight');
    expect(onChange).toHaveBeenLastCalledWith('music');
    await press(tabs()[0]!, 'ArrowLeft');
    expect(onChange).toHaveBeenLastCalledWith('sfx');
    await press(tabs()[1]!, 'Home');
    expect(onChange).toHaveBeenLastCalledWith('music');
    await press(tabs()[1]!, 'End');
    expect(onChange).toHaveBeenLastCalledWith('sfx');

    onChange.mockClear();
    await press(tabs()[1]!, 'a');
    expect(onChange).not.toHaveBeenCalled();
  });
});
