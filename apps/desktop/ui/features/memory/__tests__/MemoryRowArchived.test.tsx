import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRow } from '../components/MemoryRow.js';
import type { MemoryRecord } from '../model/types.js';

let host: HTMLDivElement;
let root: Root;

const archivedMemory: MemoryRecord = {
  id: 'memory-1', scope_kind: 'project', scope_id: 'project-1',
  title: 'Check lockfile', body: 'Run the lockfile check before release.',
  labels: [], refs: [], status: 'archived', revision: 1,
  confirmed_count: 0, created_by: { kind: 'user' },
  helpful_count: 0, harmful_count: 0, created_at: 100, updated_at: 100,
  archived_at: 100,
};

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

describe('MemoryRow archived presentation', () => {
  it('keeps the archive action discoverable without hover on touch and narrow screens', async () => {
    await act(async () => root.render(<MemoryRow
      memory={{ ...archivedMemory, status: 'active', archived_at: null }}
      onOpen={vi.fn()}
      onArchive={vi.fn()}
      onRestore={vi.fn()}
    />));

    const archive = host.querySelector<HTMLButtonElement>('[aria-label="Archive Check lockfile"]');
    expect(archive).not.toBeNull();
    expect(archive?.className).not.toContain('opacity-0');
    expect(archive?.className).not.toContain('opacity-70');
  });

  it('retains readable text and an Archived status without dimming every control', async () => {
    await act(async () => {
      root.render(<MemoryRow memory={archivedMemory} onOpen={vi.fn()} onArchive={vi.fn()} onRestore={vi.fn()} />);
    });

    expect(host.textContent).toContain('Archived');
    expect(host.firstElementChild?.className).not.toContain('opacity-70');
    expect(host.querySelector('h3')?.className).toContain('text-muted-foreground');
    expect(host.querySelector('[aria-label="Restore Check lockfile"]')).not.toBeNull();
    expect(host.querySelector('[data-memory-row-status]')?.className).toContain('items-center');
    expect(host.querySelector('[data-memory-row-chevron]')?.className).toContain('justify-center');
  });
});
