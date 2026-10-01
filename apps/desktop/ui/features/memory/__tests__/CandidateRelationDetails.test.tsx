import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CandidateRelationDetails } from '../components/CandidateRelationDetails.js';
import type { MemoryCandidateRecord, MemoryRecord } from '../model/types.js';

let host: HTMLDivElement;
let root: Root;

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

describe('CandidateRelationDetails', () => {
  it('shows only the added lines for an adds-to suggestion', async () => {
    const candidate: MemoryCandidateRecord = {
      id: 'candidate', scope_kind: 'project', scope_id: 'project', title: 'Use pnpm', body: 'Use pnpm\nRun the lockfile check', labels: [], applies_when: null, refs: [], status: 'pending', origin: 'scan', confidence: 1, created_at: 0, relation: 'adds_detail', target_memory_id: 'memory',
    };
    const target: MemoryRecord = {
      id: 'memory', scope_kind: 'project', scope_id: 'project', title: 'Use pnpm', body: 'Use pnpm', labels: [], applies_when: null, refs: [], status: 'active', revision: 1, confirmed_count: 0, created_by: { kind: 'user' }, helpful_count: 0, harmful_count: 0, created_at: 0, updated_at: 0,
    };

    await act(async () => {
      root.render(<CandidateRelationDetails candidate={candidate} target={target} />);
    });

    expect(host.textContent).toContain('Adds to');
    expect(host.textContent).toContain('Run the lockfile check');
    expect(host.textContent).not.toContain('Added: Use pnpm');
  });
});
