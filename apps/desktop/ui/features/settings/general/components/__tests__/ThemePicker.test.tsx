import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ThemePicker } from '../ThemePicker.js';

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

const radios = () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]'));

test('every theme is a radio with a preview drawn in its own colors, light ones in light mode', async () => {
  await act(async () => root.render(<ThemePicker value="graphite" onChange={() => undefined} />));
  expect(radios()).toHaveLength(8);
  expect(radios()[0]?.getAttribute('aria-checked')).toBe('true');
  const paper = host.querySelector('[data-palette-preview="paper"]');
  const dark = host.querySelector('[data-palette-preview="slate"]');
  expect(paper?.getAttribute('data-theme')).toBe('light');
  expect(dark?.hasAttribute('data-theme')).toBe(false);
});

test('clicking or arrowing chooses a theme', async () => {
  const onChange = vi.fn();
  await act(async () => root.render(<ThemePicker value="graphite" onChange={onChange} />));
  await act(async () => radios().find((radio) => radio.textContent === 'Paper')?.click());
  expect(onChange).toHaveBeenLastCalledWith('paper');
  await act(async () => radios()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(onChange).toHaveBeenLastCalledWith('paper');
  await act(async () => radios()[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(onChange).toHaveBeenLastCalledWith('exec-dark');
  expect(radios().filter((radio) => radio.tabIndex === 0)).toHaveLength(1);
});
