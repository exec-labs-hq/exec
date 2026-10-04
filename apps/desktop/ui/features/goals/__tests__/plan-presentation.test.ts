import { expect, test } from 'vitest';

import {
  planAttention,
  planEditorFile,
  planFileTitle,
  planKindBadge,
  planMetaLine,
  planNextStep,
  planProgress,
  planTabs,
} from '../model/plan-presentation.js';
import { planFile, planItem } from './plan-fixtures.js';

test('a card only calls out what needs a person', () => {
  expect(planAttention(planItem({ lane: 'planned' }))).toBe('Awaiting approval');
  expect(planAttention(planItem({ lane: 'drafting', invalidReason: 'x' }))).toBe('Invalid header');
  for (const lane of ['drafting', 'approved', 'building', 'done'] as const) {
    expect(planAttention(planItem({ lane }))).toBeNull();
  }
});

test('the kind badge is hidden for the common case', () => {
  expect(planKindBadge(planItem())).toBeNull();
  expect(planKindBadge(planItem({ kind: 'decision' }))).toBe('Decision');
});

test('the meta line and next step follow the plan state', () => {
  expect(planMetaLine(planItem({ lane: 'building', kind: 'bug' }))).toBe('EXE-42 · Bug · Building');
  expect(planNextStep(planItem({ lane: 'building', checklistDone: 2, checklistTotal: 5 }))).toBe('2 of 5 checklist items done.');
  expect(planNextStep(planItem({ lane: 'building' }))).toBe('The agent is building this plan.');
  expect(planNextStep(planItem({ lane: 'approved' }))).toBe('Approved. The agent starts building next.');
});

test('files read as people name them, and the editor opens the active file or plan.md', () => {
  const tech = planFile({ name: 'technical-prd-01-port.md', label: 'Tech PRD 1', topic: 'Port' });
  const item = planItem({ files: [planFile(), tech] });

  expect(planFileTitle(tech)).toBe('Tech PRD 1 · Port');
  expect(planFileTitle(planFile())).toBe('Plan');
  expect(planTabs(item).map((tab) => [tab.id, tab.label, tab.hint])).toEqual([
    ['overview', 'Overview', null],
    ['plan.md', 'Plan', 'plan.md'],
    ['technical-prd-01-port.md', 'Tech PRD 1', 'technical-prd-01-port.md'],
  ]);
  expect(planEditorFile(item, 'technical-prd-01-port.md')).toBe('technical-prd-01-port.md');
  expect(planEditorFile(item, 'overview')).toBe('plan.md');
  expect(planEditorFile(item, 'gone.md')).toBe('plan.md');
});

test('progress is a bounded whole percent', () => {
  expect(planProgress(0, 0)).toBe(0);
  expect(planProgress(1, 3)).toBe(33);
  expect(planProgress(9, 3)).toBe(100);
});
