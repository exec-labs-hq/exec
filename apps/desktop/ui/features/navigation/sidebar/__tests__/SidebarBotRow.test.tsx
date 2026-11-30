import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';
import { SidebarBotRow } from '../SidebarBotRow.js';
import { SidebarStatusIcon } from '../SidebarStatusIcon.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const bot: TaskSummary = {conversationId:'research',scopeId:'personal',title:'Research partner',purpose:'personal',
  appearance:{preset:'blue',isDefault:false},harnessDisplayName:'Codex',modelDisplayName:'GPT-6.2',state:'needs_attention',updatedAt:1};

test('Needs you uses the worktree attention icon at the far right without a text token', async () => {
  await act(async () => root.render(<>
    <SidebarBotRow task={bot} active={false} onOpen={vi.fn()} />
    <div data-reference="worktree"><SidebarStatusIcon status={{state:'needs_you',label:'Needs you',detail:''}} /></div>
  </>));
  const row = host.firstElementChild!;
  const indicator = row.querySelector('[role=status][aria-label="Needs you"]');
  expect(indicator).not.toBeNull();
  expect(indicator?.querySelector('svg')?.outerHTML).toBe(host.querySelector('[data-reference=worktree] svg')?.outerHTML);
  expect(indicator?.querySelector('svg')?.getAttribute('class')).toContain('text-warning');
  expect(indicator?.getAttribute('tabindex')).toBeNull();
  expect([...(indicator?.children ?? [])].every((el) => el.tagName.toLowerCase() === 'svg' || el.classList.contains('sr-only'))).toBe(true);
  expect(row.lastElementChild?.contains(indicator)).toBe(true);
  expect(row.lastElementChild?.className).toContain('ml-auto');
  expect(row.querySelector('button .sr-only')?.textContent).toContain('Needs you');
});

test('idle bots show no status indicator and the active row is marked current', async () => {
  await act(async () => root.render(<SidebarBotRow task={{...bot,state:'idle'}} active onOpen={vi.fn()} />));
  expect(host.querySelector('[role=status]')).toBeNull();
  expect(host.querySelector('button')?.getAttribute('aria-current')).toBe('true');
});

test('opening, editing and archiving stay separate from the attention icon', async () => {
  const open = vi.fn();
  const edit = vi.fn();
  const archive = vi.fn();
  await act(async () => root.render(<SidebarBotRow task={bot} active onOpen={open} onEdit={edit}>
    <button type="button" aria-label="Archive bot" onClick={archive}>Archive</button>
  </SidebarBotRow>));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit Research partner"]')?.click());
  expect(edit).toHaveBeenCalledExactlyOnceWith('research');
  expect(open).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Archive bot"]')?.click());
  expect(archive).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>('button')?.click());
  expect(open).toHaveBeenCalledExactlyOnceWith('research');
});

test('working bots show the spinner status instead of a text label', async () => {
  await act(async () => root.render(<SidebarBotRow task={{...bot,state:'working'}} active={false} onOpen={vi.fn()} />));
  expect(host.querySelector('[role=status][aria-label="Working"]')).not.toBeNull();
});

test('running Copilot row keeps actions focusable without hover padding reflow, uses tabular-nums, and renders non-focusable status with Copilot icon', async () => {
  await act(async () => root.render(
    <SidebarBotRow task={{ ...bot, state: 'working', harnessDisplayName: 'Copilot' }} active={false} onOpen={vi.fn()} onEdit={vi.fn()}>
      <button type="button" aria-label="Archive bot">Archive</button>
    </SidebarBotRow>,
  ));
  const row = host.firstElementChild as HTMLElement;
  const mainButton = row.querySelector<HTMLButtonElement>(':scope > button')!;
  expect(mainButton.classList.contains('group-hover/task:pr-14')).toBe(false);

  const editButton = row.querySelector<HTMLButtonElement>('[aria-label="Edit Research partner"]')!;
  const actionRail = [...row.children].find((el) => el.contains(editButton)) as HTMLElement;
  expect(actionRail.classList.contains('hidden')).toBe(false);
  expect(actionRail.classList.contains('opacity-0')).toBe(true);
  expect(actionRail.classList.contains('pointer-events-none')).toBe(true);

  const stampEl = [...mainButton.querySelectorAll('span')].find(
    (el) => el.children.length === 0 && el.textContent !== bot.title && !el.classList.contains('sr-only'),
  )!;
  expect(stampEl.classList.contains('tabular-nums')).toBe(true);

  const indicatorRail = row.lastElementChild as HTMLElement;
  expect(indicatorRail.querySelector('[role="status"]')).not.toBeNull();
  expect(indicatorRail.querySelector('[tabindex="0"]')).toBeNull();
  expect(indicatorRail.querySelector('img[src*="copilot"]')).not.toBeNull();
});

test('the row button is named by the title alone, with the date and state as its description', async () => {
  await act(async () => root.render(<SidebarBotRow task={bot} active={false} onOpen={vi.fn()} />));
  const button = host.querySelector('button')!;
  const text = (ids: string | null) => (ids ?? '').split(' ').map((id) => host.querySelector(`[id="${id}"]`)?.textContent).join(' ');
  expect(text(button.getAttribute('aria-labelledby'))).toBe('Research partner');
  expect(text(button.getAttribute('aria-describedby'))).toContain('Needs you');
});
