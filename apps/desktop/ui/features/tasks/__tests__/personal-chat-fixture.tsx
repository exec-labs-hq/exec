import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import type { PersonalResourceOpenPort } from '../model/personal-types.js';
import type { RunView, WorkerView } from '../../orchestration/public.js';
import { LiveTaskChat } from '../components/LiveTaskChat.js';
import { ports } from './personal-chat-ports.js';
import { item, piDelegate, run as makeRun, worker } from '../model/__tests__/personal-fixtures.js';

export { item, piDelegate, ports, worker };

export const chatView = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  items, visibleTails: [], actions: { reconnecting: false, openAttachment: ports.openAttachment, respond: ports.respond },
  liveTail: { scrollRef: { current: null }, onScroll: vi.fn() }, state: 'idle', error: null, initialLoading: false,
  pendingItems: [], turns: [], incompleteTurns: new Set(), retryLoad: vi.fn(), loadOlder: vi.fn(), jumpToLatest: vi.fn(),
  isAtLatest: true, hasOlder: false, decisionsByItemId: new Map(), settledByItemId: new Map(), ...extra,
});

export const personalRun = (workers: WorkerView[], extra: Partial<RunView> = {}): RunView =>
  makeRun([worker('root', null), ...workers], 'personal', extra);

export async function mountChat(extra: { onCompose?: (text: string) => void; onOpenResource?: PersonalResourceOpenPort } = {}) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = () => act(async () => root.render(<LiveTaskChat conversationId="personal" purpose="personal"
    worktreePath={null} bottomInset={0} onViewChanges={vi.fn()} onReviewChanges={vi.fn()} onReconnect={vi.fn()}
    onStartNewChat={vi.fn()} onStateChange={vi.fn()} {...extra} />));
  await render();
  const button = (label: string) => {
    const found = [...host.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label);
    if (!found) throw new Error(`Missing button: ${label}`);
    return found as HTMLButtonElement;
  };
  return { host, button, render, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}
