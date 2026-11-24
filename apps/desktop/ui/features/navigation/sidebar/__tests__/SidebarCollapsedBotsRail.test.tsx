import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { SidebarCollapsedBotsRail } from '../SidebarCollapsedBotsRail.js';
import { VoiceModeGlyph } from '../../../../components/icons/index.js';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';

vi.mock('@astryxdesign/core/Icon', () => ({ Icon: ({ icon }: { icon: unknown }) => <span data-glyph={icon === VoiceModeGlyph ? 'baymax' : 'other'} /> }));
vi.mock('@astryxdesign/core/Tooltip', () => ({
  Tooltip: ({ content, children }: { content: string; children: React.ReactNode }) => <span data-tooltip={content}>{children}</span>,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: Array<{ host: HTMLDivElement; root: ReturnType<typeof createRoot> }> = [];
afterEach(async () => {
  for (const entry of mounted.splice(0)) {
    await act(async () => entry.root.unmount());
    entry.host.remove();
  }
});

const bot = (id: string, state: TaskSummary['state'], preset: string): TaskSummary => ({
  conversationId: id, scopeId: 's', title: id, purpose: 'personal', harnessDisplayName: null, modelDisplayName: null, state, updatedAt: 1,
  ...({ appearance: { preset, isDefault: true } } as object),
});

function mount(props: Partial<React.ComponentProps<typeof SidebarCollapsedBotsRail>> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  const onExpand = vi.fn();
  const onNewBot = vi.fn();
  act(() => root.render(
    <SidebarCollapsedBotsRail
      bots={[bot('a', 'idle', 'teal'), bot('b', 'idle', 'coral')]}
      active={false}
      onExpand={onExpand}
      onNewBot={onNewBot}
      {...props}
    />,
  ));
  return { host, onExpand, onNewBot, button: host.querySelector<HTMLButtonElement>('[aria-label^="Bots"]')! };
}

test('renders one Bots button however many bots exist, and it expands the sidebar', () => {
  const { host, button, onExpand } = mount();
  expect(host.querySelectorAll('button')).toHaveLength(2);
  act(() => button.click());
  expect(onExpand).toHaveBeenCalledTimes(1);
});

test('New bot stays available, and without an expandable sidebar it is the only entry', () => {
  const { host, onNewBot } = mount({ onExpand: undefined });
  expect(host.querySelector('[aria-label^="Bots"]')).toBeNull();
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="New bot"]')!.click());
  expect(onNewBot).toHaveBeenCalledTimes(1);
});

test('always shows the shared Baymax mark, whether or not a bot is open', () => {
  for (const active of [false, true]) {
    const { button } = mount({ active });
    expect(button.querySelector('[data-glyph]')?.getAttribute('data-glyph')).toBe('baymax');
    expect(button.querySelector('svg')).toBeNull();
  }
});

test('highlights the entry only while active is true', () => {
  const idle = mount({ active: false }).button;
  expect(idle.getAttribute('data-active')).toBeNull();
  expect(idle.getAttribute('aria-current')).toBeNull();
  const open = mount({ active: true }).button;
  expect(open.getAttribute('data-active')).toBe('true');
  expect(open.getAttribute('aria-current')).toBe('true');
  expect(open.className).toContain('bg-accent');
});

test('flags attention visually and in the accessible name only while some bot needs it', () => {
  const idleRail = mount({ bots: [bot('a', 'idle', 'teal'), bot('b', 'working', 'coral')] });
  expect(idleRail.host.querySelector('[data-attention]')).toBeNull();
  expect(idleRail.button.getAttribute('aria-label')).toBe('Bots');
  expect(idleRail.button.closest('[data-tooltip]')?.getAttribute('data-tooltip')).toBe('Bots');

  const attnRail = mount({ bots: [bot('a', 'idle', 'teal'), bot('c', 'needs_attention', 'violet')] });
  expect(attnRail.host.querySelector('[data-attention]')).not.toBeNull();
  expect(attnRail.button.getAttribute('aria-label')).toBe('Bots, needs attention');
  expect(attnRail.button.closest('[data-tooltip]')?.getAttribute('data-tooltip')).toBe('Bots, needs attention');
});
