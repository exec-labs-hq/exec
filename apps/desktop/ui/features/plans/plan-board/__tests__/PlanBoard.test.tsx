import { act, useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { planItem } from '../../__tests__/plan-fixtures.js';
import type { PlanBoardItem } from '../../model/plan-board.js';
import type { PlanBoardState } from '../../runtime/usePlanBoard.js';

const mocks = vi.hoisted(() => ({ state: { current: undefined as unknown as PlanBoardState } }));
vi.mock('../../runtime/usePlanBoard.js', () => ({ usePlanBoard: () => mocks.state.current }));
vi.mock('../PlanModal.js', () => ({
  PlanModal: ({ item, tab, onClose, onOpenChat, onOpenPlanFile }: {
    item: PlanBoardItem;
    tab: string;
    onClose: () => void;
    onOpenChat: (id: string) => void;
    onOpenPlanFile: (target: { threadId: string; folder: string; file: string }) => Promise<void>;
  }) => {
    const closeRef = useRef<HTMLButtonElement>(null);
    useEffect(() => { closeRef.current?.focus(); }, []);
    return (
      <div data-modal={`${item.folder}|${tab}`}>
        <button ref={closeRef} type="button" data-close onClick={onClose} />
        <button type="button" data-chat onClick={() => onOpenChat('thread_9')} />
        <button type="button" data-editor onClick={() => void onOpenPlanFile({ threadId: 'thread_9', folder: item.folder, file: 'plan.md' }).catch(() => undefined)} />
      </div>
    );
  },
}));

import { PlanBoard } from '../PlanBoard.js';
import { PlansPage } from '../../screens/PlansPage.js';

let host: HTMLDivElement;
let root: Root;
const refresh = vi.fn();
const onOpenChat = vi.fn();
const onOpenPlanFile = vi.fn();

function plan(id: string, lane: PlanBoardItem['lane']): PlanBoardItem {
  return planItem({ folder: `${id}-x`, id, lane, title: `Title ${id}`, threadId: null });
}

function setState(overrides: Partial<PlanBoardState>): void {
  mocks.state.current = {
    items: [], projectName: 'Exec', truncated: false, status: 'ready', announcement: null, refresh, ...overrides,
  };
}

async function render(repositoryId: string | null = 'repo_1'): Promise<void> {
  await act(async () => root.render(<PlanBoard repositoryId={repositoryId} onOpenChat={onOpenChat} onOpenPlanFile={onOpenPlanFile} />));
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
  vi.clearAllMocks();
});

test('renders the approved queue and review lane alongside the other plan statuses', async () => {
  setState({ items: [plan('EXE-1', 'planned'), plan('EXE-2', 'approved'), plan('EXE-3', 'reviewing'), plan('EXE-4', 'done')] });
  await render();

  const lanes = [...host.querySelectorAll('[data-plan-lane]')].map((lane) => lane.getAttribute('aria-label'));
  expect(lanes).toEqual(['Drafting, 0 plans', 'Planned, 1 plan', 'To do, 1 plan', 'Building, 0 plans', 'In review, 1 plan', 'Done, 1 plan']);
  expect(host.textContent).toContain('Nothing drafting.');
  expect(host.querySelectorAll('[data-plan-card]')).toHaveLength(4);
});

test('a card shows its author harness icon only when the author is known', async () => {
  setState({ items: [planItem({ folder: 'EXE-1-x', id: 'EXE-1', authorHarnessId: 'codex' }), planItem({ folder: 'EXE-2-x', id: 'EXE-2', authorHarnessId: null })] });
  await render();

  const cards = host.querySelectorAll('[data-plan-card]');
  expect(cards[0]?.querySelector('[data-plan-author] img')?.getAttribute('alt')).toBe('Written by Codex');
  expect(cards[1]?.querySelector('[data-plan-author]')).toBeNull();
});

test('shows the loading, empty, no-repository, and error states from the Design PRD', async () => {
  setState({ status: 'loading' });
  await render();
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading plans');

  setState({ status: 'ready' });
  await render();
  expect(host.textContent).toContain('No plans yet');
  expect(host.textContent).toContain('Plans appear here when an agent creates one in Plan mode.');
  expect(host.querySelector('.border-border')).not.toBeNull();
  expect(host.querySelector('.border-dashed')).not.toBeNull();
  expect(host.querySelector('.border-dotted')).toBeNull();
  expect(host.querySelector('.lucide-square-kanban')).not.toBeNull();

  await render(null);
  expect(host.textContent).toContain('Open a repository');

  setState({ status: 'error' });
  await render();
  expect(host.textContent).toContain("Couldn't load plans.");
  const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again')!;
  await act(async () => { retry.click(); });
  expect(refresh).toHaveBeenCalled();
});

test('keeps the last plans visible behind a refresh error and a truncation notice', async () => {
  setState({ items: [plan('EXE-1', 'planned')], status: 'error', truncated: true });
  await render();

  expect(host.textContent).toContain("Couldn't refresh plans.");
  expect(host.textContent).toContain('Showing the newest plans.');
  expect(host.querySelectorAll('[data-plan-card]')).toHaveLength(1);
});

test('announces a lane move in a polite live region', async () => {
  setState({ items: [plan('EXE-1', 'reviewing')], announcement: 'EXE-1 moved to In review.' });
  await render();

  const live = host.querySelector('[aria-live="polite"]')!;
  expect(live.textContent).toBe('EXE-1 moved to In review.');
  expect(live.className).toContain('sr-only');
});

test('a card opens the modal on the requested tab and the modal can open the chat', async () => {
  setState({ items: [plan('EXE-1', 'planned')] });
  await render();

  await act(async () => { host.querySelector<HTMLButtonElement>('[data-plan-open]')!.click(); });
  expect(document.querySelector('[data-modal]')?.getAttribute('data-modal')).toBe('EXE-1-x|overview');

  await act(async () => { document.querySelector<HTMLButtonElement>('[data-chat]')!.click(); });
  expect(onOpenChat).toHaveBeenCalledWith('thread_9');
  expect(document.querySelector('[data-modal]')).toBeNull();
});

test('the modal closes when its plan leaves the board', async () => {
  setState({ items: [plan('EXE-1', 'planned')] });
  await render();
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-plan-open]')!.click(); });
  expect(document.querySelector('[data-modal]')).not.toBeNull();

  setState({ items: [] });
  await render();

  expect(document.querySelector('[data-modal]')).toBeNull();
});

test('a plan that comes back after leaving does not reopen the modal', async () => {
  setState({ items: [plan('EXE-1', 'planned')] });
  await render();
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-plan-open]')!.click(); });
  setState({ items: [] });
  await render();

  setState({ items: [plan('EXE-1', 'planned')] });
  await render();

  expect(document.querySelector('[data-modal]')).toBeNull();
});

test('changing repositories closes the modal even when both have the same plan folder', async () => {
  const renderProject = async (id: string) => act(async () => {
    root.render(<PlansPage
      repositories={[{ id, name: id }]}
      activeRepositoryId={id}
      onOpenChat={onOpenChat}
      onOpenPlanFile={onOpenPlanFile}
    />);
  });
  setState({ items: [plan('EXE-1', 'planned')] });
  await renderProject('repo_1');
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-plan-open]')!.click(); });
  expect(host.querySelector('[data-modal]')).not.toBeNull();

  setState({ items: [plan('EXE-1', 'building')] });
  await renderProject('repo_2');

  expect(host.querySelector('[data-plan-lane="building"] [data-plan-card]')).not.toBeNull();
  expect(host.querySelector('[data-modal]')).toBeNull();
});

test('opening a plan file in its workspace closes the modal, and a failure keeps it open', async () => {
  setState({ items: [plan('EXE-1', 'planned')] });
  await render();
  const open = async () => {
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-plan-open]')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-editor]')!.click(); });
  };

  onOpenPlanFile.mockRejectedValueOnce(new Error('gone'));
  await open();
  expect(document.querySelector('[data-modal]')).not.toBeNull();

  onOpenPlanFile.mockResolvedValueOnce(undefined);
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-editor]')!.click(); });
  expect(onOpenPlanFile).toHaveBeenLastCalledWith({ threadId: 'thread_9', folder: 'EXE-1-x', file: 'plan.md' });
  expect(document.querySelector('[data-modal]')).toBeNull();
});

test('restores focus to the card, its remounted lane copy, or the board without stealing chat or editor focus', async () => {
  setState({ items: [plan('EXE-1', 'planned'), plan('EXE-2', 'done')] });
  await render();

  const boardRegion = host.querySelector<HTMLElement>('[role="region"][aria-label="Plan board"]')!;
  const openFirst = host.querySelector<HTMLButtonElement>('[data-plan-card="EXE-1-x"] [data-plan-open]')!;
  await act(async () => { boardRegion.focus(); openFirst.click(); });
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-close]')!.click(); });
  expect(document.activeElement).toBe(openFirst);

  await act(async () => { openFirst.focus(); openFirst.click(); });
  expect(document.activeElement).toBe(document.querySelector('[data-close]'));
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-close]')!.click(); });
  expect(document.activeElement).toBe(openFirst);

  await act(async () => { openFirst.focus(); openFirst.click(); });
  setState({ items: [plan('EXE-1', 'building'), plan('EXE-2', 'done')] });
  await render();
  const movedCard = host.querySelector<HTMLButtonElement>('[data-plan-lane="building"] [data-plan-card="EXE-1-x"] [data-plan-open]')!;
  expect(movedCard).not.toBe(openFirst);
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-close]')!.click(); });
  expect(document.activeElement).toBe(movedCard);

  await act(async () => { movedCard.focus(); movedCard.click(); });
  setState({ items: [plan('EXE-2', 'done')] });
  await render();
  expect(document.activeElement).toBe(host.querySelector('[role="region"][aria-label="Plan board"]'));

  const chatSink = document.createElement('button');
  document.body.append(chatSink);
  onOpenChat.mockImplementationOnce(() => { chatSink.focus(); });
  const openSecond = host.querySelector<HTMLButtonElement>('[data-plan-card="EXE-2-x"] [data-plan-open]')!;
  await act(async () => { openSecond.focus(); openSecond.click(); });
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-chat]')!.click(); });
  expect(document.activeElement).toBe(chatSink);

  onOpenPlanFile.mockImplementationOnce(async () => { chatSink.focus(); });
  await act(async () => { openSecond.focus(); openSecond.click(); });
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-editor]')!.click(); });
  expect(document.activeElement).toBe(chatSink);
  chatSink.remove();
});
