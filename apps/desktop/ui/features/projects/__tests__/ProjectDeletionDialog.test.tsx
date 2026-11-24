import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProjectDeletionDialog } from '../components/ProjectDeletionDialog.js';
import type { ProjectDeletionDialogProps } from '../model/project-deletion.js';

let host: HTMLDivElement;
let root: Root;
const close = vi.fn();
const remove = vi.fn();
const retry = vi.fn();
const project = {id: 'repo-a', name: 'Atlas Console'};
const loops = Array.from({length: 7}, (_, index) => ({
  id: `loop-${index}`, projectId: 'repo-a', name: `Loop ${index + 1}`,
  latestRunPhase: index === 0 ? 'running' as const : 'settled' as const,
}));
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove(); vi.clearAllMocks();});
async function render(overrides: Partial<ProjectDeletionDialogProps> = {}) {
  await act(async () => root.render(<ProjectDeletionDialog repository={project} loops={loops} loopsStatus="ready"
    onClose={close} onDeleteRepository={remove} onRetry={retry} {...overrides} />));
}
const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === label);

test('project confirmation names the project and lists only five Loops with a truthful remainder', async () => {
  await render();
  expect(host.textContent).toContain('Delete project "Atlas Console"?');
  expect(host.textContent).toContain('This removes the project from Exec.');
  expect(host.textContent).toContain('All of its Loops will also be deleted:');
  expect(host.querySelectorAll('li')).toHaveLength(5);
  expect(host.textContent).toContain('Loop 1working now');
  expect(host.textContent).toContain('and 2 more');
  expect(host.textContent).not.toContain('Loop 6');
  expect(host.textContent).toContain('Running Loops are stopped and their schedules end.');
});

test('every project has confirmation, and a project without Loops omits the consequences block', async () => {
  await render({repository: {id: 'repo-b', name: 'Release tooling'}});
  expect(host.textContent).toContain('Delete project "Release tooling"?');
  expect(host.textContent).not.toContain('All of its Loops');
  expect(host.textContent).not.toContain('Running Loops');
  expect(host.querySelector('ul')).toBeNull();
  expect(button('Delete project')?.disabled).toBe(false);
});

test('Cancel is the initial focus and cancels without invoking project deletion', async () => {
  await render();
  expect(document.activeElement).toBe(button('Cancel'));
  await act(async () => button('Cancel')?.click());
  expect(close).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
});

test('Escape cancels the shared modal and the destructive action stays quiet', async () => {
  await render();
  expect(host.querySelector('dialog')?.getAttribute('role')).toBe('alertdialog');
  expect(button('Delete project')?.getAttribute('data-variant')).toBe('ghost');
  await act(async () => host.querySelector('dialog')?.dispatchEvent(new Event('cancel', {cancelable: true})));
  expect(close).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
});

test('loading cannot hide affected Loops behind an enabled Delete action', async () => {
  await render({loopsStatus: 'loading', loops: []});
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Loading project Loops...');
  expect(button('Delete project')?.disabled).toBe(true);
  await act(async () => button('Delete project')?.click());
  expect(remove).not.toHaveBeenCalled();
});

test('Loop loading failure leaves Cancel and Try again available without destructive admission', async () => {
  await render({loopsStatus: 'error'});
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load this project's Loops.");
  expect(button('Delete project')?.disabled).toBe(true);
  await act(async () => button('Try again')?.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test('confirmation closes before deleting the captured project and never removes individual Loops', async () => {
  const calls: string[] = [];
  await render({onClose: () => calls.push('close'), onDeleteRepository: (id) => calls.push(id)});
  await act(async () => button('Delete project')?.click());
  expect(calls).toEqual(['close', 'repo-a']);
});

test('working annotations follow live phase rather than a completed or paused schedule', async () => {
  await render({loops: [
    {id: 'queued', projectId: 'repo-a', name: 'Queued', latestRunPhase: 'queued'},
    {id: 'preparing', projectId: 'repo-a', name: 'Preparing', latestRunPhase: 'preparing'},
    {id: 'paused', projectId: 'repo-a', name: 'Needs answer', latestRunPhase: 'needs_human'},
    {id: 'done', projectId: 'repo-a', name: 'Achieved', latestRunPhase: 'settled'},
  ]});
  const rows = [...host.querySelectorAll('li')].map((row) => row.textContent);
  expect(rows).toEqual(['Queuedworking now', 'Preparingworking now', 'Needs answer', 'Achieved']);
});

test('no selected project leaves no modal or destructive controls mounted', async () => {
  await render({repository: null});
  expect(host.querySelector('dialog')).toBeNull();
  expect(button('Delete project')).toBeUndefined();
});
