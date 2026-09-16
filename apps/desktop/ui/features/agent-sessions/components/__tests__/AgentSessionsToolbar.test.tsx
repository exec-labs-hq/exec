import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AgentSessionsToolbar, type AgentSessionsToolbarProps } from '../AgentSessionsToolbar.js';

let host: HTMLDivElement;
let root: Root;

function props(overrides: Partial<AgentSessionsToolbarProps> = {}): AgentSessionsToolbarProps {
  return {
    repositoryId: 'repository_1',
    threadId: 'thread_1',
    initialLoading: false,
    refreshing: false,
    updatedAt: Date.now() / 1000,
    scope: 'current',
    stale: false,
    partial: null,
    onRefresh: vi.fn(),
    onNewSession: vi.fn(),
    onScopeChange: vi.fn(),
    ...overrides,
  };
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

test('preserves live status, disabled actions, and scope-tab selection', async () => {
  const onScopeChange = vi.fn();
  await act(async () => {
    root.render(
      <AgentSessionsToolbar
        {...props({
          repositoryId: null,
          threadId: null,
          initialLoading: true,
          onScopeChange,
        })}
      />,
    );
  });

  const status = host.querySelector('[role="status"]');
  expect(status?.getAttribute('aria-live')).toBe('polite');
  expect(status?.textContent).toContain('Looking for agent sessions');
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')?.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('[aria-label="New session"]')?.disabled).toBe(true);

  const current = host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
  expect(current?.textContent).toContain('Current Project');
  const all = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    .find((button) => button.textContent === 'All Projects');
  await act(async () => all?.click());
  expect(onScopeChange).toHaveBeenCalledWith('all');
});

test('preserves stale and partial retry copy through the existing refresh callback', async () => {
  const onRefresh = vi.fn();
  await act(async () => {
    root.render(<AgentSessionsToolbar {...props({ stale: true, onRefresh })} />);
  });
  expect(host.textContent).toContain("Couldn't update agent sessions.");
  const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
  await act(async () => retry?.click());
  expect(onRefresh).toHaveBeenCalledOnce();

  await act(async () => {
    root.render(<AgentSessionsToolbar {...props({ partial: 'source_limited', onRefresh })} />);
  });
  expect(host.textContent).toContain('Showing the most recent sessions.');
});
