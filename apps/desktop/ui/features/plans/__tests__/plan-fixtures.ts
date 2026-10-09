import type { PlanBoardItem, PlanFile } from '../model/plan-board.js';

/** One plan file with sensible defaults; override only what a test needs. */
export function planFile(overrides: Partial<PlanFile> = {}): PlanFile {
  return {
    name: 'plan.md', label: 'Plan', topic: null, kind: 'feature', status: 'planned', revision: 'r1', checklist: null,
    ...overrides,
  };
}

/** One board card with sensible defaults; override only what a test needs. */
export function planItem(overrides: Partial<PlanBoardItem> = {}): PlanBoardItem {
  return {
    folder: 'EXE-42-port-config', id: 'EXE-42', kind: 'feature', lane: 'planned', invalidReason: null,
    title: 'Websocket port follows the dev server port', summary: 'One port source for both servers',
    updatedAt: '2026-10-02T14:02:00Z', threadId: 'thread_1', authorHarnessId: 'codex', workspaceThreadId: 'thread_1', checklistDone: 0, checklistTotal: 0,
    files: [planFile()], latestReview: null,
    ...overrides,
  };
}
