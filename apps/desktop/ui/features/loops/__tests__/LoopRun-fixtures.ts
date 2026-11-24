import type { LoopRunSnapshot } from '../model/run-page.js';

export function runPage(overrides: Partial<LoopRunSnapshot> = {}): LoopRunSnapshot {
  return {
    loop: { id: 'loop-1', name: 'Dependency drift', goal: 'Dependencies are current.', schedulePaused: true, pauseSource: 'system', pauseReason: 'blocked' },
    run: { id: 'run-1', number: 5, pursuitId: 'pursuit-1', phase: 'settled', outcome: 'stopped', verdict: 'blocked', startedAtMs: 1000, endedAtMs: 2000, resumedBy: null },
    pause: { code: 'blocked', title: 'Needs you', happened: 'The agent needs your answer.', issue: 'Choose the registry.', next: 'Answer, then choose Resume Run.', detail: 'Registry A or registry B', occurredAtMs: 2000, awaitingInput: true, question: 'Which registry should I publish to?' },
    events: [{ atMs: 1000, kind: 'started', code: null, text: 'Run started' }, { atMs: 2000, kind: 'paused', code: 'blocked', text: 'Paused: the agent needs you' }],
    workspace: { threadId: 'thread-1', branch: 'loop-work', archived: false, conversationId: 'old-conversation' },
    resume: { allowed: true, refusal: null, messageRequired: true }, summary: null, report: null,
    ...overrides,
  };
}

export function resumedPage(overrides: Partial<LoopRunSnapshot> = {}): LoopRunSnapshot {
  const base = runPage();
  return runPage({ ...overrides, run: { ...base.run, id: 'run-2', number: 6, pursuitId: 'pursuit-2', phase: 'preparing', outcome: null, verdict: null, endedAtMs: null }, pause: null, resume: { allowed: false, refusal: 'not_paused', messageRequired: false }, workspace: { threadId: 'thread-1', branch: 'loop-work', archived: false, conversationId: null }, ...overrides });
}
