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
  expect(indicator?.getAttribute('tabindex')).toBe('0');
  expect(indicator?.textContent).toBe('');
  expect(row.lastElementChild?.contains(indicator)).toBe(true);
  expect(row.lastElementChild?.className).toContain('ml-auto');
  expect(row.querySelector('button .sr-only')?.textContent).toBe('Needs you');
});

test.each(['idle','working'] as const)('%s bots do not show an attention indicator', async state => {
  await act(async () => root.render(<SidebarBotRow task={{...bot,state}} active onOpen={vi.fn()} />));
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
