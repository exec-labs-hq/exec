import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceDestinationMenu } from '../VoiceDestinationMenu.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const choices = [{ id: 'tasks', name: 'Tasks' }, { id: 'project:1', name: 'vox' }, { id: 'project:2', name: 'api' }];
const show = async (selectedId: string | null, onChoose = vi.fn()): Promise<ReturnType<typeof vi.fn>> => {
  await act(async () => { root.render(<VoiceDestinationMenu choices={choices} selectedId={selectedId} onChoose={onChoose} />); });
  return onChoose;
};
const options = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('[role=option]')];

test('it is a labelled list of every place, in order, under a quiet heading', async () => {
  await show('tasks');
  expect(host.querySelector('[role=listbox]')?.getAttribute('aria-label')).toBe('Send work to');
  expect(host.textContent).toContain('Send work to');
  expect(options().map((option) => option.textContent)).toEqual(['Tasks', 'vox', 'api']);
});

test('only the current place is selected, and it is marked with a check without a background fill', async () => {
  await show('tasks');
  expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
  expect(options().map((option) => option.querySelector('svg') !== null)).toEqual([true, false, false]);
  expect(options().every((option) => !option.className.split(/\s+/).includes('bg-muted'))).toBe(true);

  await show('project:1');
  expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
  expect(options().map((option) => option.querySelector('svg') !== null)).toEqual([false, true, false]);
  expect(options().every((option) => !option.className.split(/\s+/).includes('bg-muted'))).toBe(true);
});

test('a row picks its own place by id, once', async () => {
  const choose = await show('tasks');
  await act(async () => { options()[2]?.click(); });
  expect(choose.mock.calls).toEqual([['project:2']]);
});

test('Tasks stays separate from the labelled project group', async () => {
  await show('tasks');
  const projects = host.querySelector('[role=group][aria-label=Projects]');
  expect(projects).not.toBeNull();
  expect([...projects!.querySelectorAll('[role=option]')].map(option => option.textContent)).toEqual(['vox', 'api']);
  expect(projects!.contains(options()[0]!)).toBe(false);
  expect(host.querySelector('[role=separator]')?.nextElementSibling).toBe(projects);
});

test('Tasks alone has no empty project section or divider', async () => {
  await act(async () => { root.render(<VoiceDestinationMenu choices={choices.slice(0, 1)} selectedId="tasks" onChoose={vi.fn()} />); });
  expect(options()).toHaveLength(1);
  expect(host.querySelector('[role=group]')).toBeNull();
  expect(host.querySelector('[role=separator]')).toBeNull();
});

test('nothing is marked when the current place cannot be offered', async () => {
  await show(null);
  expect(options().every((option) => option.getAttribute('aria-selected') === 'false')).toBe(true);
});

test('a long list keeps every place and scrolls inside a bounded menu, with the heading fixed above it', async () => {
  const many = Array.from({ length: 24 }, (_, n) => ({ id: `p${n}`, name: `project-${n}` }));
  await act(async () => { root.render(<VoiceDestinationMenu choices={many} selectedId="p0" onChoose={vi.fn()} />); });
  const menu = host.querySelector('[data-testid=destination-menu]');
  const scroller = host.querySelector('.quiet-scrollbar');
  expect(options()).toHaveLength(24);
  expect((menu as HTMLElement | null)?.style.maxHeight).toBe('280px');
  expect(menu?.className).toContain('overflow-hidden');
  expect(scroller?.className).toContain('overflow-y-auto');
  expect(scroller?.className).toContain('overscroll-contain');
  expect(scroller?.querySelectorAll('[role=option]')).toHaveLength(24);
  expect(menu?.firstElementChild?.textContent).toBe('Send work to');
  // The same panel look as the prompt box's own lists beside it.
  expect(menu?.className).toContain('border-border-strong');
  expect(menu?.className).toContain('bg-card');
});
