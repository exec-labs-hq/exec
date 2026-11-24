import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getMemory, updateMemory } from '../api/client.js';
import { MemoryDetailScreen } from '../screens/MemoryDetailScreen.js';

const resolve = vi.hoisted(() => vi.fn());
vi.mock('../api/client.js', () => ({
  getMemory: vi.fn(), updateMemory: vi.fn(), submitMemoryFeedback: vi.fn(),
  archiveMemory: vi.fn(), restoreMemory: vi.fn(), resolveMemoryConflict: resolve,
}));
const readRef = { read_token: 'current-token', revision: 2, content_hash: 'current' };
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  resolve.mockResolvedValue(undefined);
  vi.mocked(getMemory).mockResolvedValue({ memory: {
    id: 'm1', scope_kind: 'user_global', title: 'Current lesson', body: 'External edit',
    labels: [], refs: [], status: 'active', revision: 2, confirmed_count: 0,
    created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0, created_at: 1, updated_at: 1,
    read_ref: readRef,
  }, evidence: [], events: [], ...{ recovery_conflicts: [{
    operation_id: 'interrupted', resolution_token: 'snapshot-token',
    targets: [{ scope_kind: 'user_global', scope_id: null, title: 'Current lesson',
      current_body: 'External edit', intended_body: 'Interrupted draft', remove: false, preview_truncated: false }],
  }] } });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(label));

it('rediscovers a durable conflict on reopen and requires a separate deliberate resolution', async () => {
  await act(async () => root.render(<MemoryDetailScreen memoryId="m1" onBack={vi.fn()} onOpenTrajectory={vi.fn()} />));
  expect(host.textContent).toContain('Interrupted draft');
  expect(host.textContent).toContain('External edit');
  expect(button('Keep current files')).toBeDefined();
  expect(resolve).not.toHaveBeenCalled();
  await act(async () => button('Edit')?.click());
  const title = host.querySelector<HTMLInputElement>('#edit-title')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(title, 'My reconciled draft');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(button('Save changes')?.disabled).toBe(true);
  const latest = await vi.mocked(getMemory).mock.results[0]!.value;
  vi.mocked(getMemory).mockResolvedValue({ ...latest, recovery_conflicts: [] });
  await act(async () => button('Keep current files')?.click());
  expect(resolve).toHaveBeenCalledWith({ operation_id: 'interrupted', resolution_token: 'snapshot-token', read_ref: readRef });
  expect(updateMemory).not.toHaveBeenCalled();
  expect(getMemory).toHaveBeenCalledTimes(2);
  expect(host.querySelector<HTMLInputElement>('#edit-title')?.value).toBe('My reconciled draft');
  expect(button('Save changes')?.disabled).toBe(false);
});

it('keeps a stale resolution blocked until an explicit fresh read', async () => {
  resolve.mockRejectedValue(new Error('Read the current files again before resolving.'));
  await act(async () => root.render(<MemoryDetailScreen memoryId="m1" onBack={vi.fn()} onOpenTrajectory={vi.fn()} />));
  await act(async () => button('Keep current files')?.click());
  expect(document.body.textContent).toContain('Read the current files again before resolving.');
  expect(getMemory).toHaveBeenCalledTimes(1);
  expect(updateMemory).not.toHaveBeenCalled();
  await act(async () => button('Edit')?.click());
  expect(button('Save changes')?.disabled).toBe(true);
});
