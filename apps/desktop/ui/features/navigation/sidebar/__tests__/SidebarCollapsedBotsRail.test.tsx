import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarCollapsedBotsRail } from '../SidebarCollapsedBotsRail.js';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';

vi.mock('@astryxdesign/core/Icon', () => ({ Icon: () => <span /> }));
vi.mock('@astryxdesign/core/Tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }));

const bot = (id: string, title: string, state: TaskSummary['state'], preset: string): TaskSummary => ({
  conversationId: id, scopeId: 's', title, purpose: 'personal', harnessDisplayName: null, modelDisplayName: null, state, updatedAt: 1,
  ...({ appearance: { preset, isDefault: true } } as object),
});

function mount(props: Partial<React.ComponentProps<typeof SidebarCollapsedBotsRail>> = {}) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const handlers = { onOpen: vi.fn(), onLoadMore: vi.fn(), onNewBot: vi.fn() };
  act(() => createRoot(host).render(
    <SidebarCollapsedBotsRail
      bots={[bot('a', 'Research', 'idle', 'teal'), bot('b', 'Design', 'needs_attention', 'coral'), bot('c', 'Plan', 'working', 'violet')]}
      activeId="b"
      hasMore={false}
      {...handlers}
      {...props}
    />,
  ));
  return { host, ...handlers };
}

test('each bot is a labelled button with its avatar, state, and a selected marker', () => {
  const { host, onOpen } = mount();
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('nav button')];
  expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Research, Ready', 'Design, Needs you', 'Plan, Working']);
  expect(buttons.map((b) => b.querySelector('svg')?.getAttribute('data-preset'))).toEqual(['teal', 'coral', 'violet']);
  expect(buttons[1]!.getAttribute('aria-current')).toBe('true');
  expect(buttons[0]!.getAttribute('aria-current')).toBeNull();
  expect(host.querySelectorAll('[data-attention]')).toHaveLength(1);
  expect(buttons[1]!.querySelector('[data-attention]')).not.toBeNull();
  act(() => buttons[0]!.click());
  expect(onOpen).toHaveBeenCalledWith('a');
});

test('scrolls independently, pages on request, and keeps New bot outside the scroller', () => {
  const none = mount();
  expect(none.host.querySelector('[aria-label="Load more bots"]')).toBeNull();
  const { host, onLoadMore, onNewBot } = mount({ hasMore: true });
  const nav = host.querySelector('nav')!;
  expect(nav.className).toContain('overflow-y-auto');
  const more = nav.querySelector<HTMLButtonElement>('[aria-label="Load more bots"]')!;
  act(() => more.click());
  expect(onLoadMore).toHaveBeenCalledTimes(1);
  const create = host.querySelector<HTMLButtonElement>('[aria-label="New bot"]')!;
  expect(nav.contains(create)).toBe(false);
  act(() => create.click());
  expect(onNewBot).toHaveBeenCalledTimes(1);
  expect(nav.className).toContain('-mx-2');
  expect(nav.className).toContain('px-2');
});

test('keyboard navigation reaches every bot without leaving the narrow scroll area', () => {
  const { host } = mount({ hasMore: true });
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('nav button')];
  buttons[0]!.focus();
  act(() => buttons[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(document.activeElement).toBe(buttons[1]);
  act(() => buttons[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
  expect(document.activeElement).toBe(buttons.at(-1));
  act(() => buttons.at(-1)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  expect(document.activeElement).toBe(buttons[0]);
});
