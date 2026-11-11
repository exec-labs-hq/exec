import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SettingsSelect } from '../components/SettingsSelect.js';

let host: HTMLDivElement;
let root: Root;

async function show(props: Partial<React.ComponentProps<typeof SettingsSelect>> = {}): Promise<HTMLSelectElement> {
  await act(async () => root.render(
    <SettingsSelect ariaLabel="Spoken voice" value="" onChange={() => undefined} {...props}>
      <option value="">Exec default</option>
      <option value="cedar">Cedar</option>
    </SettingsSelect>,
  ));
  return host.querySelector('select') as HTMLSelectElement;
}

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

test('is a named native select showing the current value', async () => {
  const select = await show({ value: 'cedar' });
  expect(select.getAttribute('aria-label')).toBe('Spoken voice');
  expect(select.value).toBe('cedar');
});

test('reports the chosen value, not the event', async () => {
  const onChange = vi.fn();
  const select = await show({ onChange });
  await act(async () => {
    select.value = 'cedar';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith('cedar');
});

test('cannot be changed while disabled', async () => {
  expect((await show({ disabled: true })).disabled).toBe(true);
});

test('draws its own chevron and hides it from assistive tech, so the native arrow is not doubled', async () => {
  const select = await show();
  expect(select.className).toContain('appearance-none');
  expect(host.querySelector('[aria-hidden="true"]')).not.toBeNull();
});
