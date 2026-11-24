import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BotAppearancePicker } from '../components/BotAppearancePicker.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const radio = (group: string, label: string) =>
  host.querySelector<HTMLButtonElement>(`[aria-label="${group}"] [aria-label="${label}"]`)!;

test('shapes and colors are independent choices that compose one preset', async () => {
  const onChange = vi.fn();
  await act(async () => root.render(<BotAppearancePicker value="pill-blue" onChange={onChange} />));
  expect(radio('Bot shape', 'Pill').getAttribute('aria-checked')).toBe('true');
  expect(radio('Bot color', 'Blue').getAttribute('aria-checked')).toBe('true');
  await act(async () => radio('Bot shape', 'Shield').click());
  expect(onChange).toHaveBeenLastCalledWith('shield-blue');
  await act(async () => radio('Bot color', 'Plum').click());
  expect(onChange).toHaveBeenLastCalledWith('pill-plum');
});

test('every shape previews in the chosen color', async () => {
  await act(async () => root.render(<BotAppearancePicker value="pill-brown" onChange={vi.fn()} />));
  const marks = [...host.querySelectorAll('[aria-label="Bot shape"] svg')];
  expect(marks).toHaveLength(18);
  expect(marks.every(mark => mark.getAttribute('data-color') === 'brown')).toBe(true);
  expect(new Set(marks.map(mark => mark.getAttribute('data-shape'))).size).toBe(18);
});

test('a legacy preset selects the shape and color it always drew', async () => {
  await act(async () => root.render(<BotAppearancePicker value="coral" onChange={vi.fn()} />));
  expect(radio('Bot shape', 'Wedge').getAttribute('aria-checked')).toBe('true');
  expect(radio('Bot color', 'Coral').getAttribute('aria-checked')).toBe('true');
});

test('arrow keys move within a group, wrap, and keep one tab stop per group', async () => {
  const onChange = vi.fn();
  await act(async () => root.render(<BotAppearancePicker value="octagon-coral" onChange={onChange} />));
  await act(async () => radio('Bot color', 'Coral').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(onChange).toHaveBeenLastCalledWith('octagon-graphite');
  expect(document.activeElement).toBe(radio('Bot color', 'Graphite'));
  for (const group of ['Bot shape', 'Bot color']) {
    expect([...host.querySelectorAll<HTMLElement>(`[aria-label="${group}"] [role="radio"]`)].filter(item => item.tabIndex === 0)).toHaveLength(1);
  }
});

test('disabled picker blocks every choice', async () => {
  await act(async () => root.render(<BotAppearancePicker value="pill-blue" disabled onChange={vi.fn()} />));
  expect([...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].every(button => button.disabled)).toBe(true);
});

test('clicking the already-selected shape or color does not emit a change', async () => {
  const onChange = vi.fn();
  await act(async () => root.render(<BotAppearancePicker value="coral" onChange={onChange} />));
  await act(async () => radio('Bot shape', 'Wedge').click());
  await act(async () => radio('Bot color', 'Coral').click());
  await act(async () => root.render(<BotAppearancePicker value="pill-blue" onChange={onChange} />));
  await act(async () => radio('Bot shape', 'Pill').click());
  await act(async () => radio('Bot color', 'Blue').click());
  expect(onChange).not.toHaveBeenCalled();
});
