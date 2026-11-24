import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import { HomeBots } from '../components/HomeBots.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bot = (id: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  conversationId: id, scopeId: `s-${id}`, title: `Bot ${id}`, purpose: 'personal', harnessDisplayName: 'Codex',
  modelDisplayName: null, state: 'idle', updatedAt: 1, ...extra,
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;
async function mount(ui: React.JSX.Element): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(ui); });
  return host;
}
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

describe('HomeBots', () => {
  it('lists bots newest first and opens one on click', async () => {
    const onOpen = vi.fn();
    const el = await mount(<HomeBots tasks={[bot('a', { updatedAt: 1 }), bot('b', { updatedAt: 2, state: 'working' })]} loaded onOpen={onOpen} />);
    const rows = [...el.querySelectorAll('li button')];
    expect(rows.map(row => row.textContent)).toEqual(['Bot bWorking', 'Bot aCodex']);
    act(() => { (rows[0] as HTMLButtonElement).click(); });
    expect(onOpen).toHaveBeenCalledWith('b');
  });

  it('invites a first bot only once the list has loaded', async () => {
    const onCreate = vi.fn();
    let el = await mount(<HomeBots tasks={[]} loaded={false} onOpen={vi.fn()} onCreate={onCreate} />);
    expect(el.textContent).toBe('');
    act(() => root?.unmount()); el.remove();
    el = await mount(<HomeBots tasks={[]} loaded onOpen={vi.fn()} onCreate={onCreate} />);
    expect(el.textContent).toContain('Meet your first bot');
    act(() => { [...el.querySelectorAll('button')].find(b => b.textContent === 'Create a bot')!.click(); });
    expect(onCreate).toHaveBeenCalledOnce();
  });
});
