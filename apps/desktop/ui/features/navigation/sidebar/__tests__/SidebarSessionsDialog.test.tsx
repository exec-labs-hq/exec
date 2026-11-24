import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EMPTY_SESSIONS, type SessionRow, type ThreadSessions } from '../../../orchestration/model/sessions.js';
import { SidebarSessionsDialog } from '../SidebarSessionsDialog.js';

const mocks = vi.hoisted(() => ({ useThreadSessions: vi.fn() }));
vi.mock('../useThreadSessions.js', () => ({ useThreadSessions: mocks.useThreadSessions }));
vi.mock('../../../../components/Modal.js', () => ({
  Modal: ({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) => (
    <div role="dialog" aria-label={title}><h2>{title}</h2><p>{subtitle}</p>{children}</div>
  ),
}));

const row = (id: string, over: Partial<SessionRow> = {}): SessionRow => ({
  id, conversationId: `conv-${id}`, terminalSlotId: null, harnessId: 'opencode', title: `Title ${id}`,
  roleLabel: 'Investigator', isolation: 'shared', statusState: 'idle', statusLabel: 'Idle', ...over,
});

const loaded = (sessions: SessionRow[], total = sessions.length): ThreadSessions => ({
  ...EMPTY_SESSIONS, sessions, counts: { ...EMPTY_SESSIONS.counts, total },
});

describe('SidebarSessionsDialog', () => {
  let host: HTMLDivElement;
  let root: Root;
  const onClose = vi.fn();
  const onSelectSession = vi.fn();

  const render = async (expectedTotal = 3): Promise<void> => {
    await act(async () => root.render(
      <SidebarSessionsDialog onClose={onClose} threadId="thread-1" worktreeName="main"
        expectedTotal={expectedTotal} onSelectSession={onSelectSession} />,
    ));
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    onClose.mockReset();
    onSelectSession.mockReset();
    mocks.useThreadSessions.mockReset();
    mocks.useThreadSessions.mockReturnValue(loaded([
      row('a', { statusState: 'idle', statusLabel: 'Idle' }),
      row('b', { statusState: 'failed', statusLabel: 'Failed' }),
      row('c', { statusState: 'working', statusLabel: 'Working', isolation: 'worktree' }),
    ]));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('lists every session under its group, what needs attention first', async () => {
    await render();
    const headings = [...host.querySelectorAll('h3')].map((heading) => heading.textContent);
    expect(headings).toEqual(['Failed1', 'In progress1', 'Idle1']);
    expect(host.textContent).toContain('Title b');
    expect(host.textContent).toContain('Just now');
    expect(host.textContent).not.toContain('Investigator - OpenCode');
    expect(host.querySelector('p')?.textContent).toBe('main - 3 sessions');
  });

  it('opens the session that is picked and closes itself', async () => {
    await render();
    const pick = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Title b'));
    await act(async () => pick?.click());
    expect(onSelectSession).toHaveBeenCalledWith(expect.objectContaining({ id: 'b', conversationId: 'conv-b' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows a session that cannot be opened yet, without letting it be clicked', async () => {
    mocks.useThreadSessions.mockReturnValue(loaded([
      row('q', { conversationId: null, statusState: 'queued', statusLabel: 'Queued' }),
    ]));
    await render(1);
    const queued = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Title q'));
    expect(queued?.hasAttribute('disabled')).toBe(true);
  });

  it('says it is loading until the first read arrives', async () => {
    mocks.useThreadSessions.mockReturnValue(EMPTY_SESSIONS);
    await render(24);
    expect(host.textContent).toContain('Loading sessions');
    expect(host.querySelector('h3')).toBeNull();
  });

  it('renders an ErrorNotice with Try again instead of infinite loading when loading fails', async () => {
    const retry = vi.fn(async () => undefined);
    mocks.useThreadSessions.mockReturnValue({ ...EMPTY_SESSIONS, error: true, retry });
    await render(24);
    expect(host.textContent).not.toContain('Loading sessions');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain("Couldn't load sessions");
    const tryAgain = [...document.body.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
    expect(tryAgain).toBeDefined();
    await act(async () => tryAgain?.click());
    expect(retry).toHaveBeenCalledOnce();
  });

  it('says how many are shown when there are more than the list holds', async () => {
    mocks.useThreadSessions.mockReturnValue(loaded([row('a'), row('b')], 900));
    await render(900);
    expect(host.textContent).toContain('Showing the 2 most pressing of 900');
  });

  it('asks for the full list, not the sidebar\'s few', async () => {
    await render();
    expect(mocks.useThreadSessions).toHaveBeenCalledWith('thread-1', 500);
  });

  it('shows time-horizon filter tabs when sessions span Today, Yesterday, and Earlier', async () => {
    const now = Date.now();
    mocks.useThreadSessions.mockReturnValue(loaded([
      row('today-1', { title: 'Fix auth today', updatedAtMs: now - 2 * 3600 * 1000 }),
      row('yesterday-1', { title: 'Audit logs yesterday', updatedAtMs: now - 30 * 3600 * 1000 }),
      row('earlier-1', { title: 'Initial migration earlier', updatedAtMs: now - 5 * 24 * 3600 * 1000 }),
    ]));
    await render(3);

    const tabs = [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
    expect(tabs).toEqual(['All3', 'Today1', 'Yesterday1', 'Earlier1']);

    const yesterdayTab = [...host.querySelectorAll('[role="tab"]')].find((tab) =>
      tab.textContent?.startsWith('Yesterday'),
    ) as HTMLButtonElement | undefined;
    await act(async () => yesterdayTab?.click());

    expect(host.textContent).toContain('Audit logs yesterday');
    expect(host.textContent).not.toContain('Fix auth today');
    expect(host.textContent).not.toContain('Initial migration earlier');
  });

  it('paginates long session histories and shows PillLoader while loading the next page', async () => {
    vi.useFakeTimers();
    try {
      const many = Array.from({ length: 15 }, (_, index) =>
        row(`s-${index + 1}`, { title: `Session item ${index + 1}` }),
      );
      mocks.useThreadSessions.mockReturnValue(loaded(many));
      await render(15);

      expect(host.textContent).toContain('Session item 12');
      expect(host.textContent).not.toContain('Session item 13');
      expect(host.textContent).toContain('Show more sessions (12 of 15)');

      const showMore = [...host.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Show more sessions'),
      );
      await act(async () => showMore?.click());

      expect(host.textContent).toContain('Loading more sessions');

      await act(async () => {
        vi.advanceTimersByTime(200);
      });

      expect(host.textContent).toContain('Session item 15');
    } finally {
      vi.useRealTimers();
    }
  });
});
