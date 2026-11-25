import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getMemory, submitMemoryFeedback, updateMemory } from '../api/client.js';
import { MemoryDetailScreen } from '../screens/MemoryDetailScreen.js';
import type { MemoryDetail, MemoryEvent, MemoryRecord } from '../model/types.js';

vi.mock('../api/client.js', () => ({
  getMemory: vi.fn(),
  updateMemory: vi.fn(),
  submitMemoryFeedback: vi.fn(),
  archiveMemory: vi.fn(),
  restoreMemory: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;

const memory: MemoryRecord = {
  id: 'm1', scope_kind: 'project', scope_id: 'proj_a',
  title: 'Check lockfile', body: 'Run the lockfile check.', labels: [], refs: [],
  status: 'active', revision: 1, confirmed_count: 0, created_by: { kind: 'agent', harness_id: 'antigravity' },
  helpful_count: 0, harmful_count: 0, created_at: 1_790_000_000, updated_at: 1_790_000_000,
};
const created: MemoryEvent = {
  id: 'e1', action: 'created', actor: { kind: 'agent', harness_id: 'antigravity' }, via: 'mcp', created_at: 1_790_000_000,
};
const edited: MemoryEvent = {
  id: 'e2', action: 'edited', actor: { kind: 'user' }, via: 'ui', created_at: 1_790_000_100,
};

function detail(overrides: Partial<MemoryDetail> = {}): MemoryDetail {
  return { memory, evidence: [], events: [created], ...overrides };
}

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((candidate) => candidate.textContent?.trim() === text);
}

function radio(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((candidate) => candidate.textContent === text);
}

async function renderDetail(): Promise<void> {
  await act(async () => root.render(<MemoryDetailScreen memoryId="m1" projectId="proj_a" onBack={vi.fn()} onOpenTrajectory={vi.fn()} />));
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

it('shows an Edited history entry right after saving, once', async () => {
  vi.mocked(getMemory)
    .mockResolvedValueOnce(detail())
    .mockResolvedValue(detail({ memory: { ...memory, labels: ['qa-ui-review'], revision: 2 }, events: [edited, created] }));
  vi.mocked(updateMemory).mockResolvedValue({ ...memory, labels: ['qa-ui-review'], revision: 2 });
  await renderDetail();
  expect(host.textContent).not.toContain('Edited by');

  await act(async () => button('Edit')?.click());
  await act(async () => button('Save changes')?.click());

  expect(host.textContent).toContain('Edited by You');
  expect(host.textContent?.match(/Edited by/g)).toHaveLength(1);
  expect(getMemory).toHaveBeenLastCalledWith('m1', 'proj_a');
});

it('shows the saved feedback choice on open and lets a person change it', async () => {
  vi.mocked(getMemory).mockResolvedValue(detail({ person_feedback: 'helpful' }));
  vi.mocked(submitMemoryFeedback).mockResolvedValue({ recorded: true });
  await renderDetail();

  expect(radio('Helpful')?.getAttribute('aria-checked')).toBe('true');
  expect(radio('Needs review')?.getAttribute('aria-checked')).toBe('false');
  expect(host.textContent).not.toContain('Feedback recorded');

  await act(async () => radio('Needs review')?.click());
  expect(submitMemoryFeedback).toHaveBeenCalledWith({ memory_id: 'm1', rating: 'outdated' });
  expect(radio('Needs review')?.getAttribute('aria-checked')).toBe('true');
  expect(radio('Helpful')?.getAttribute('aria-checked')).toBe('false');
});

it('keeps the earlier choice visible when saving feedback fails', async () => {
  vi.mocked(getMemory).mockResolvedValue(detail());
  vi.mocked(submitMemoryFeedback).mockRejectedValue(new Error('Memory is unavailable right now.'));
  await renderDetail();
  expect(radio('Helpful')?.getAttribute('aria-checked')).toBe('false');

  await act(async () => radio('Helpful')?.click());
  expect(radio('Helpful')?.getAttribute('aria-checked')).toBe('false');
  expect(document.body.textContent).toContain('Memory is unavailable right now.');
});
