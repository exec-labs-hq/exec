import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceDestinationMenu } from '../VoiceDestinationMenu.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const choices = [{ id: 'personal:a', name: 'Research', kind: 'bot' as const }, { id: 'project:1', name: 'vox' }, { id: 'project:2', name: 'api' }];
const show = async (selectedId: string | null, onChoose = vi.fn()): Promise<ReturnType<typeof vi.fn>> => {
  await act(async () => { root.render(<VoiceDestinationMenu choices={choices} selectedId={selectedId} onChoose={onChoose} />); });
  return onChoose;
};
const options = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('[role=option]')];

test('creating a bot opens setup without choosing an unnamed conversation', async () => {
  const create = vi.fn();
  const choose = vi.fn();
  await act(async () => root.render(<VoiceDestinationMenu choices={choices} selectedId="project:1"
    onChoose={choose} onCreateBot={create} />));
  const action = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes('Create bot'));
  expect(action).toBeTruthy();
  await act(async () => action?.click());
  expect(create).toHaveBeenCalledOnce();
  expect(choose).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('Open Bots');
});

test('it is a labelled list of every place, in order, under a quiet heading', async () => {
  await show('personal:a');
  expect(host.querySelector('[role=listbox]')?.getAttribute('aria-label')).toBe('Choose destination');
  expect(host.textContent).toContain('Choose destination');
  expect(options().map((option) => option.textContent)).toEqual(['Research', 'vox', 'api']);
});

test('only the current place is selected, and it is marked with a check without a background fill', async () => {
  await show('personal:a');
  expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
  expect(options().map((option) => option.querySelector('[data-testid=destination-selected]') !== null)).toEqual([true, false, false]);
  expect(options().every((option) => !option.className.split(/\s+/).includes('bg-muted'))).toBe(true);

  await show('project:1');
  expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
  expect(options().map((option) => option.querySelector('[data-testid=destination-selected]') !== null)).toEqual([false, true, false]);
  expect(options().every((option) => !option.className.split(/\s+/).includes('bg-muted'))).toBe(true);
});

test('a row picks its own place by id, once', async () => {
  const choose = await show('personal:a');
  await act(async () => { options()[2]?.click(); });
  expect(choose.mock.calls).toEqual([['project:2']]);
});

test('keyboard navigation moves among destinations without selecting one or entering footer actions', async () => {
  const choose = await show('personal:a');
  options()[0]?.focus();
  await act(async () => options()[0]?.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown',bubbles:true})));
  expect(document.activeElement).toBe(options()[1]);
  await act(async () => options()[1]?.dispatchEvent(new KeyboardEvent('keydown', {key:'End',bubbles:true})));
  expect(document.activeElement).toBe(options()[2]);
  expect(choose).not.toHaveBeenCalled();
});

test('Bots stay separate from the labelled project group', async () => {
  await show('personal:a');
  const projects = host.querySelector('[role=group][aria-label=Projects]');
  expect(projects).not.toBeNull();
  expect([...projects!.querySelectorAll('[role=option]')].map(option => option.textContent)).toEqual(['vox', 'api']);
  expect(projects!.contains(options()[0]!)).toBe(false);
  expect(host.querySelector('[role=separator]')?.nextElementSibling).toBe(projects);
});

test('a bot alone has no empty project section or divider', async () => {
  await act(async () => { root.render(<VoiceDestinationMenu choices={choices.slice(0, 1)} selectedId="personal:a" onChoose={vi.fn()} />); });
  expect(options()).toHaveLength(1);
  expect(host.querySelectorAll('[role=group]')).toHaveLength(1);
  expect(host.querySelector('[role=separator]')).toBeNull();
});

test('group and footer dividers span the panel instead of inheriting row insets', async () => {
  await act(async () => root.render(<VoiceDestinationMenu choices={[{id:'personal:research',name:'Research',kind:'bot' as const},...choices]}
    selectedId="personal:research" onChoose={vi.fn()} onCreateBot={vi.fn()} />));
  const list = host.querySelector('[role=listbox]');
  const divider = list?.querySelector('[role=separator]');
  expect(divider?.parentElement).toBe(list);
  expect(list?.className.split(/\s+/).some(value => /^(p|px)-/.test(value))).toBe(false);
  expect(divider?.className.split(/\s+/).some(value => /^(m|mx|ml|mr)-/.test(value))).toBe(false);
  const create = [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes('Create bot'));
  expect(create?.parentElement?.parentElement).toBe(host.querySelector('[data-testid=destination-menu]'));
  expect(create?.parentElement?.className).toContain('border-t');
  expect(create?.className).not.toContain('border-t');
});

test('the footer action does not leave a divider above a projects-only list', async () => {
  await act(async () => root.render(<VoiceDestinationMenu choices={choices.slice(1)} selectedId="project:1" onChoose={vi.fn()} onCreateBot={vi.fn()} />));
  expect(options().map(option => option.textContent)).toEqual(['vox', 'api']);
  expect(host.querySelector('[role=separator]')).toBeNull();
});

test('nothing is marked when the current place cannot be offered', async () => {
  await show(null);
  expect(options().every((option) => option.getAttribute('aria-selected') === 'false')).toBe(true);
});

test('a long list keeps every place and scrolls inside a bounded menu, with the heading fixed above it', async () => {
  const many = Array.from({ length: 24 }, (_, n) => ({ id: `project:p${n}`, name: `project-${n}` }));
  await act(async () => { root.render(<VoiceDestinationMenu choices={many} selectedId="project:p0" onChoose={vi.fn()} />); });
  const menu = host.querySelector('[data-testid=destination-menu]');
  const scroller = host.querySelector('.quiet-scrollbar');
  expect(options()).toHaveLength(24);
  expect((menu as HTMLElement | null)?.style.maxHeight).toBe('280px');
  expect(menu?.className).toContain('overflow-hidden');
  expect(scroller?.className).toContain('overflow-y-auto');
  expect(scroller?.className).toContain('overscroll-contain');
  expect(scroller?.querySelectorAll('[role=option]')).toHaveLength(24);
  expect(menu?.firstElementChild?.textContent).toBe('Choose destination');
  // The same panel look as the prompt box's own lists beside it.
  expect(menu?.className).toContain('border-border-strong');
  expect(menu?.className).toContain('bg-card');
});
