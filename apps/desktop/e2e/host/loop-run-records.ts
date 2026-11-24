import type { LoopRun, RunOutcome } from '../../ui/features/loops/model/loop-run.js';
import type { LoopRunSnapshot } from '../../ui/features/loops/model/run-page.js';
import type { E2eSeedState } from '../fixtures/seed-state.js';

export type LoopDefinition = E2eSeedState['loops']['definitions'][number];
export type RunWire = Omit<LoopRun, 'summary' | 'waitingOnPerson'> & {
  verdictSummary: string | null;
  waitingOnPerson: boolean;
};
export interface OwnedLoopRun { page: LoopRunSnapshot; history: RunWire }

function waitingOnPerson(page: LoopRunSnapshot): boolean {
  return page.run.phase === 'settled' && page.pause != null && page.run.resumedBy == null;
}

export function runRecord(state: E2eSeedState, definition: LoopDefinition, page: LoopRunSnapshot, trigger: 'schedule' | 'manual', brief = definition.goal): OwnedLoopRun {
  const now = state.nowMs;
  return { page, history: {
    id: page.run.id, loopId: definition.loopId, pursuitId: page.run.pursuitId,
    verdict: page.run.verdict, verdictSummary: page.summary,
    waitingOnPerson: waitingOnPerson(page),
    userId: state.fapi.userId, organizationId: state.organizations.activeOrganization?.id ?? 'org_acme123',
    repositoryId: definition.repositoryId, attemptNo: page.run.number, reseatCount: 0, trigger,
    threadId: page.workspace?.threadId ?? null, parentConversationId: page.workspace?.conversationId ?? null,
    phase: page.run.phase, outcome: page.run.outcome as RunOutcome | null,
    briefSnapshot: brief, maxRunSeconds: definition.timeLimitSeconds,
    reportTimestampMs: now, scheduledForMs: trigger === 'schedule' ? now - 60_000 : null,
    deadlineAtMs: now + definition.timeLimitSeconds * 1000, startedAtMs: page.run.startedAtMs,
    endedAtMs: page.run.endedAtMs, version: 1, createdAtMs: now, updatedAtMs: now,
  } };
}

export function historyRow(record: OwnedLoopRun): RunWire {
  const { page, history } = record;
  return structuredClone({ ...history, phase: page.run.phase, outcome: page.run.outcome as RunOutcome | null,
    startedAtMs: page.run.startedAtMs, endedAtMs: page.run.endedAtMs,
    waitingOnPerson: waitingOnPerson(page),
    threadId: page.workspace?.threadId ?? null, parentConversationId: page.workspace?.conversationId ?? null });
}
