import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CandidateComparison } from '../components/CandidateComparison.js';
import type { MemoryRecord } from '../model/types.js';

const target: MemoryRecord = {
  id: 'memory-1', scope_kind: 'project', scope_id: 'project-1',
  title: 'Use pnpm', body: 'Install dependencies with pnpm.', labels: [], refs: [],
  status: 'active', revision: 1, confirmed_count: 0, created_by: { kind: 'agent', harness_id: 'pi' },
  helpful_count: 0, harmful_count: 0, created_at: 1, updated_at: 1,
};

describe('CandidateComparison', () => {
  it('keeps the existing memory and edited proposal visible for a decision', () => {
    const html = renderToStaticMarkup(createElement(CandidateComparison, {
      target, proposedBody: 'Install dependencies with pnpm, then run the setup script.',
    }));

    expect(html).toContain('Compare with existing memory');
    expect(html).toContain(target.body);
    expect(html).toContain('Install dependencies with pnpm, then run the setup script.');
    expect(html).not.toContain('How this relates');
  });
});
