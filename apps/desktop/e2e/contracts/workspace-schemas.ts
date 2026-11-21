import { decodePlanBoard } from '../../ui/features/plans/model/plan-board.js';
import { decodePlanReviews, decodeWorkspaceReviews } from '../../ui/features/reviews/model/review-report.js';
import {
  array, boolean as b, count as n, decoded, id, integer, nullable as nil,
  object as obj, oneOf as en, text as s,
} from './schema.js';

const digest = obj({ id, reviewed_at: s, open_count: n, total_count: n });
const checklist = obj({ done: n, total: n, items: array(obj({ id, text: s, done: b })) });
const fileKind = en('feature', 'bug', 'ideation', 'decision', 'request', 'technical-prd', 'design-prd');
const lane = en('drafting', 'planned', 'approved', 'building', 'reviewing', 'done');
const file = obj({ name: s, label: s, topic: nil(s), kind: fileKind, status: nil(lane), revision: s, checklist: nil(checklist) });
const board = decoded(obj({
  project_name: s, truncated: b,
  items: array(obj({
    folder: s, id, kind: en('feature', 'bug', 'ideation', 'decision'),
    lane, invalid_reason: nil(s),
    title: s, summary: s, updated_at: s, thread_id: nil(s), author_harness_id: nil(s),
    workspace_thread_id: nil(s), checklist_done: n, checklist_total: n, files: array(file), latest_review: nil(digest),
  })),
}), decodePlanBoard);
const reviewReport = obj({
  file: s, id, revision: s, invalid_reason: nil(s), plan_folder: nil(s), reviewer: s,
  reviewed_at: s, summary: s, open_count: n,
  findings: array(obj({ id, severity: en('high', 'medium', 'low'), title: s, resolved: b, path: nil(s), line: nil(n) })),
});
const reviews = decoded(obj({ plan_folder: nil(s), reports: array(reviewReport) }), decodeWorkspaceReviews);
export const planFileReadResponse = obj({ text: s });
export const planReviewListResponse = decoded(obj({ reports: array(reviewReport) }), decodePlanReviews);
const liveness = en('queued', 'starting', 'working', 'waiting_for_children', 'needs_parent', 'quiet', 'ready', 'stopping', 'stopped', 'failed');
const worker = obj({
  id, parentWorkerId: nil(s), role: en('orchestrator', 'worker'), roleId: s, roleName: s, planner: b,
  title: s, mutationCapability: en('read_only', 'mutating'), liveness, generation: n,
  interfaceMode: en('managed', 'terminal', 'external'), harnessId: nil(s), modelId: nil(s), modelEffort: nil(s),
  conversationId: nil(s), terminalSlotId: nil(s), lastActivity: nil(s), latestReport: nil(s),
  latestReportSource: nil(en('explicit', 'fallback')), latestReportRevision: nil(n), statusState: nil(liveness),
  headline: nil(s), task: nil(s), lastEventAtMs: integer, startedAtMs: nil(integer), endedAtMs: nil(integer),
  mayHaveMutated: b, failureCode: nil(s), holdsWriteLease: b,
  path: nil(s), isolation: en('shared', 'worktree'), worktreeId: nil(s), roleSource: en('builtin', 'settings', 'adhoc'),
  savedRoleId: nil(s), openQuestions: n,
}, {
  personalReceipt: obj({
    generation: n, reportRevision: nil(n), source: nil(en('explicit', 'fallback')),
    status: en('checking', 'ready', 'partly_finished', 'finished_without_report'),
    declaredArtifacts: n, resolvedArtifacts: n,
  }),
});
const receipt = obj({
  id, roleId: s, state: en('pending', 'queued', 'started', 'refused', 'settled'), workerId: nil(s),
  queueId: nil(s), failureCode: nil(s), failureMessage: nil(s), createdAtMs: integer, updatedAtMs: integer,
});

export const WORKSPACE_SCHEMAS = {
  PlanBoardSnapshot: board,
  WorkspaceReviewSnapshot: reviews,
  OrchestrationThreadContext: obj({
    runId: id, threadId: id, parentConversationId: nil(id), parentTitle: s, createdAtMs: integer, workers: array(worker),
    receipts: array(receipt), wakesPausedAtMs: nil(integer),
  }, { externalSessionId: nil(id), externalClientLabel: nil(s), externalConnectionState: nil(s) }),
};
