import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MemoryCreatePanel } from '../components/MemoryCreatePanel.js';

const { createMemory } = vi.hoisted(() => ({ createMemory: vi.fn() }));
vi.mock('../api/client.js', () => ({ createMemory }));

function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
}

it('keeps the host the Personal note draft was opened on', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  const hostId = 'ssh_0123456789abcdef';
  const onCreated = vi.fn();
  const onCancel = vi.fn();
  const project = { project_id: `${hostId}__p1`, display_name: 'SSH project', memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0 };
  const render = (projectId: string) => root.render(
    <MemoryCreatePanel activeProjectId={projectId} projects={[project]} onCancel={onCancel} onCreated={onCreated} />,
  );
  try {
    createMemory.mockResolvedValue({ id: `${hostId}__m1` });
    await act(async () => render(project.project_id));
    const personal = [...el.querySelectorAll<HTMLElement>('[role="radio"]')].find((item) => item.textContent === 'Across projects')!;
    await act(async () => personal.click());
    await act(async () => render('local-project'));
    await act(async () => {
      setFieldValue(el.querySelector<HTMLInputElement>('#edit-title')!, 'Personal note');
      setFieldValue(el.querySelector<HTMLTextAreaElement>('#edit-body')!, 'Keep this on SSH.');
    });
    const save = [...el.querySelectorAll('button')].find((button) => button.textContent?.includes('Save memory'))!;
    await act(async () => save.click());

    expect(createMemory).toHaveBeenCalledWith(expect.objectContaining({
      hostId,
      scope_kind: 'user_global',
      scope_id: null,
    }));
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});
