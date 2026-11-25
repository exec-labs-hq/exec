import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryWriteConflict } from '../api/checkedWrite.js';
import { getMemory, restoreMemory, updateMemory } from '../api/client.js';
import { MemoryDetailScreen } from '../screens/MemoryDetailScreen.js';

vi.mock('../api/client.js', () => ({
  getMemory: vi.fn(), updateMemory: vi.fn(), submitMemoryFeedback: vi.fn(),
  archiveMemory: vi.fn(), restoreMemory: vi.fn(),
}));
const readRef = { read_token: 'checkout-a-token', revision: 3, content_hash: 'original-digest' };
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.mocked(getMemory).mockResolvedValue({ memory: {
    id: 'm1', scope_kind: 'project', scope_id: 'proj_a', title: 'Original', body: 'Original lesson',
    labels: [], refs: [], status: 'active', revision: 3, confirmed_count: 0,
    created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0, created_at: 1, updated_at: 1,
    ...{ read_ref: readRef },
  }, evidence: [], events: [] });
  vi.mocked(updateMemory).mockRejectedValue(new MemoryWriteConflict());
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });

it('pins a save to the displayed read reference and retains a conflicting draft', async () => {
  await act(async () => root.render(<MemoryDetailScreen memoryId="m1" projectId="proj_a" onBack={vi.fn()} onOpenTrajectory={vi.fn()} />));
  await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Edit')?.click());
  const title = host.querySelector<HTMLInputElement>('#edit-title')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'My unsaved draft');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save changes'))?.click());
  expect(updateMemory).toHaveBeenCalledWith(expect.objectContaining({ read_ref: readRef, operation_id: expect.any(String) }));
  expect(host.querySelector<HTMLInputElement>('#edit-title')?.value).toBe('My unsaved draft');
  expect(document.body.textContent).toContain('This memory changed. Your draft is kept. Read it again before saving.');
  expect(getMemory).toHaveBeenCalledTimes(1);
});

it('requires an explicit fresh read and preserves the draft during conflict recovery', async () => {
  await act(async () => root.render(<MemoryDetailScreen memoryId="m1" projectId="proj_a" onBack={vi.fn()} onOpenTrajectory={vi.fn()} />));
  const button = (label: string) => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes(label));
  await act(async () => button('Edit')?.click());
  const title = host.querySelector<HTMLInputElement>('#edit-title')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'Retain this draft');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Save changes')?.click());
  expect(button('Save changes')?.disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  const notice = document.body.querySelector('[role="alert"]');
  expect(notice?.textContent).toContain('This memory changed. Your draft is kept. Read it again before saving.');
  expect(notice?.querySelector('button')?.textContent).toContain('Read latest memory');
  const original = await vi.mocked(getMemory).mock.results[0]!.value;
  const latestRef = { ...readRef, revision: 4, content_hash: 'new-digest', read_token: 'new-token' };
  vi.mocked(getMemory).mockResolvedValue({ ...original, memory: { ...original.memory, body: 'Another person changed this lesson', read_ref: latestRef } });
  await act(async () => button('Read latest memory')?.click());
  expect(host.querySelector<HTMLInputElement>('#edit-title')?.value).toBe('Retain this draft');
  expect(host.textContent).toContain('Another person changed this lesson');
  expect(updateMemory).toHaveBeenCalledTimes(1);
  expect(button('Save changes')?.disabled).toBe(false);
  await act(async () => button('Save changes')?.click());
  expect(updateMemory).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Retain this draft', read_ref: latestRef }));
});

it('shows a restore conflict and offers a fresh read without retrying the mutation', async () => {
  const original = await vi.mocked(getMemory)('m1', 'proj_a');
  vi.mocked(getMemory).mockResolvedValue({ ...original, memory: { ...original.memory, status: 'archived' } });
  vi.mocked(restoreMemory).mockRejectedValue(new MemoryWriteConflict());
  await act(async () => root.render(<MemoryDetailScreen memoryId="m1" projectId="proj_a" onBack={vi.fn()} onOpenTrajectory={vi.fn()} />));
  await act(async () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Restore')?.click());
  expect(document.body.textContent).toContain('This memory changed.');
  expect(document.body.textContent).toContain('Read latest memory');
  expect(restoreMemory).toHaveBeenCalledTimes(1);
});
