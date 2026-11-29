import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { PlanBoardItem } from '../../plans/public.js';
import { LoopPlanFact } from '../components/LoopPlanFact.js';
import type { LoopView } from '../model/contracts.js';

const { planBoardList } = vi.hoisted(() => ({ planBoardList: vi.fn() }));
vi.mock('../../plans/public.js', () => ({ planBoardList }));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: async () => () => undefined,
}));

const hostId = 'ssh_0123456789abcdef';
const projectId = `${hostId}__repo-1`;
const threadId = `${hostId}__thread-1`;
const folder = 'EXE-1-ship';
const plan: PlanBoardItem = {
  folder,
  id: `${hostId}__EXE-1`,
  kind: 'feature',
  lane: 'planned',
  invalidReason: null,
  title: 'Ship',
  summary: 'Prepare the release.',
  updatedAt: '2026-11-29T00:00:00Z',
  threadId,
  authorHarnessId: null,
  workspaceThreadId: threadId,
  checklistDone: 1,
  checklistTotal: 2,
  files: [],
  latestReview: null,
};

const loop: LoopView = {
  id: `${hostId}__loop-1`,
  projectId,
  projectName: 'Exec',
  name: 'Release',
  goal: 'Prepare the release.',
  state: 'enabled',
  schedule: null,
  timeLimitSeconds: 7200,
  nextDueAtMs: null,
  version: 1,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  planBoardList.mockResolvedValue({ projectName: 'Exec', items: [plan], truncated: false });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

test.each([folder, `${hostId}__${folder}`, `${hostId}~${folder}`, `${hostId}::${folder}`])(
  'opens remote Plan reference %s in its owning workspace',
  async (planRef) => {
    const onOpenPlan = vi.fn(async () => undefined);
    await act(async () => root.render(<LoopPlanFact loop={{ ...loop, planRef }} onOpenPlan={onOpenPlan} />));

    expect(planBoardList).toHaveBeenCalledWith(projectId);
    const action = container.querySelector('button');
    expect(action?.textContent).toBe('EXE-1 - 1 of 2 done');
    await act(async () => action?.click());
    expect(onOpenPlan).toHaveBeenCalledWith({ threadId, folder, file: 'plan.md' });
  },
);

test('does not open a same-named Plan when the reference belongs to another host', async () => {
  const onOpenPlan = vi.fn(async () => undefined);
  const planRef = `ssh_fedcba9876543210__${folder}`;
  await act(async () => root.render(<LoopPlanFact loop={{ ...loop, planRef }} onOpenPlan={onOpenPlan} />));

  expect(container.querySelector('button')).toBeNull();
  expect(onOpenPlan).not.toHaveBeenCalled();
});
