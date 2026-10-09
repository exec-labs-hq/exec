import { expect, it } from 'vitest';
import { assessCandidate } from '../model/candidate-review.js';
import type { MemoryCandidateRecord } from '../model/types.js';

const candidate: MemoryCandidateRecord = {
  id: 'candidate', title: 'Check the lockfile', body: 'Use the project lockfile.',
  scope_kind: 'project', scope_id: 'project', origin: 'scan', relation: 'new', confidence_level: 'high', status: 'pending',
  labels: [], refs: [], confidence: 1, created_at: 1, writer_harness_id: 'pi',
};

it.each(['when installing packages', 'before installing packages', 'after changing dependencies'])(
  'keeps the trigger grammatical: %s', (applies_when) => {
    const assessment = assessCandidate({ ...candidate, applies_when });
    expect(assessment.rationale).toContain(`for use ${applies_when}.`);
    expect(assessment.rationale).not.toContain('when when');
  },
);

it('asks for a scope check on scanned suggestions proposed across projects', () => {
  const assessment = assessCandidate({ ...candidate, scope_kind: 'user_global' });
  expect(assessment.scopeNote).toContain('Confirm this applies across projects');
  expect(assessment.scopeNote).toContain('Project scope');
  expect(assessment.needsRewrite).toBe(false);
  expect(assessCandidate(candidate).scopeNote).toBeNull();
});
