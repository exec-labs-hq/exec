import { expect, test } from 'vitest';
import { EMPTY_OVERVIEW, overviewKey, personalOverview } from '../personal-overview.js';
import { computePanelLayout, PANEL_OVERVIEW_DOCK_THRESHOLD } from '../resource-panel-geometry.js';
import { initialPanelState, resourcePanelReducer } from '../resource-panel-state.js';
import type { PersonalContent, PersonalWorkRow } from '../personal-types.js';

const row = (patch: Partial<PersonalWorkRow>): PersonalWorkRow => ({
  workerId: 'w', presentationId: 'w', depth: 0, title: 'Worker', label: 'Working', tone: 'active', cause: null,
  canStop: true, canRetry: false, canSteer: true, needsAnswer: false, generation: 1, questions: [], results: [], missing: [], ...patch,
});
const work = (...rows: PersonalWorkRow[]): PersonalContent => ({ kind: 'work', id: 'g', pending: false, rows });
const question = (text: string): PersonalWorkRow['questions'][number] => ({ kind: 'question', id: 'q', workerId: 'w-ask', text, message: {} as never });

test('a chat with no delegated work has the empty overview', () => {
  expect(personalOverview([])).toBe(EMPTY_OVERVIEW);
  expect(personalOverview([{ kind: 'message', id: 'm', role: 'user', text: 'hi' }])).toBe(EMPTY_OVERVIEW);
});

test('workers waiting on the person are listed first with their question, and every worker stays in the work list', () => {
  const asking = row({ workerId: 'w-ask', title: 'Pick', needsAnswer: true, label: 'Needs your answer', tone: 'warning', questions: [question('Park or beach?')] });
  const child = row({ workerId: 'w-child', depth: 1 });
  const overview = personalOverview([work(asking, child)]);
  expect(overview.needsYou).toEqual([expect.objectContaining({ workerId: 'w-ask', ask: 'Park or beach?' })]);
  expect(overview.work.map((entry) => [entry.workerId, entry.depth])).toEqual([['w-ask', 0], ['w-child', 1]]);
  expect(overview.summary).toBe('1 needs you, 1 working');
});

test('equal work gives equal keys, and any visible change gives a new one', () => {
  const a = personalOverview([work(row({}))]);
  expect(overviewKey(personalOverview([work(row({}))]))).toBe(overviewKey(a));
  expect(overviewKey(personalOverview([work(row({ label: 'Ready', tone: 'success' }))]))).not.toBe(overviewKey(a));
});

test('with no resource selected the panel is a fixed 320px sidebar that docks only beside a usable chat', () => {
  expect(computePanelLayout(1200, 900, true)).toEqual({ mode: 'docked', panelWidth: 320, chatWidth: 879 });
  expect(computePanelLayout(PANEL_OVERVIEW_DOCK_THRESHOLD, 420, true)).toMatchObject({ mode: 'docked', panelWidth: 320 });
  expect(computePanelLayout(PANEL_OVERVIEW_DOCK_THRESHOLD - 1, 420, true)).toEqual({ mode: 'replace' });
  expect(computePanelLayout(null, 420, true)).toEqual({ mode: 'replace' });
});

test('overview deselects the resource and keeps every entry open', () => {
  const open = resourcePanelReducer(initialPanelState, {
    type: 'open', ref: { kind: 'document', resourceId: 'd', workerId: null }, title: 'Report', claim: null, isProtected: () => false,
  });
  const back = resourcePanelReducer(open, { type: 'overview' });
  expect(back).toMatchObject({ open: true, activeKey: null });
  expect(back.entries).toHaveLength(1);
  expect(resourcePanelReducer(back, { type: 'overview' })).toBe(back);
});
