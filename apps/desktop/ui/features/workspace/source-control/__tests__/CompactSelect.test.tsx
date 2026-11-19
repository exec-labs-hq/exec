import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CompactSelect } from '../components/CompactSelect.js';

let host: HTMLDivElement;
let root: Root;
const change = vi.fn();
const options = [
  { value: 'squash', label: 'Squash' },
  { value: 'merge', label: 'Merge' },
  { value: 'rebase', label: 'Rebase' },
] as const;

const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
const optionButtons = () => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'));
const press = (target: Element, key: string) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  change.mockClear();
  act(() => {
    root.render(<CompactSelect ariaLabel="Merge method" value="merge" options={options} onChange={change} />);
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test('opening focuses the selected option and the trigger names the list it controls', async () => {
  await act(async () => trigger().click());
  expect(document.activeElement).toBe(optionButtons()[1]);
  expect(trigger().getAttribute('aria-controls')).toBe(host.querySelector('[role="listbox"]')!.id);
});

test('arrow keys move through options and Enter-style activation selects then restores focus', async () => {
  await act(async () => trigger().click());
  await press(document.activeElement!, 'ArrowDown');
  expect(document.activeElement).toBe(optionButtons()[2]);
  await press(document.activeElement!, 'ArrowDown');
  expect(document.activeElement).toBe(optionButtons()[0]);
  await act(async () => (document.activeElement as HTMLElement).click());
  expect(change).toHaveBeenCalledWith('squash');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

test('Escape closes the list without selecting and returns focus to the trigger', async () => {
  await act(async () => trigger().click());
  await press(document.activeElement!, 'Escape');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(change).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger());
});
