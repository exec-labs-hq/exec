import { decodeLoopRunPage } from '../../ui/features/loops/model/loop-run.js';
import { decodeLoopRunSnapshot } from '../../ui/features/loops/model/run-page-decode.js';
import {
  array, boolean as b, count as n, decoded, dictionary, id, integer, json,
  nullable as nil, number, object as obj, oneOf as en, text as s, tuple,
} from './schema.js';

export const publicUser = obj({
  id, email: s, email_verified: b, display_name: s, given_name: s, family_name: s, avatar_url: s,
});
const role = en('org:admin', 'org:member');
const organization = obj({
  id, name: s, slug: s, image_url: s, verification_status: en('unverified', 'domain_verified'),
  archived: b, current_role: role,
  capabilities: array(en(
    'organization.read', 'organization.update', 'organization.archive', 'members.read',
    'members.invite', 'members.manage', 'invitations.read', 'invitations.manage',
    'domains.manage', 'usage.read_self', 'usage.read_all',
  )),
});
export const serviceError = obj({ code: s, message: s, retryable: b }, {
  requestId: s, operationId: s,
  suggestedAction: obj({
    kind: en('retry', 'restart_service', 'open_settings', 'reveal_path', 'open_external'), label: s,
  }),
});
export const runPhase = en('queued', 'preparing', 'running', 'needs_human', 'settled');
const pauseSource = en('user', 'system');
const verdict = en('achieved', 'continue', 'blocked');
const runOutcome = en('succeeded', 'failed', 'stopped', 'time_limit_exceeded');
const isolationMode = en('project_worktree', 'sandbox_per_run');
const loopRunHistory = decoded(obj({
  items: array(obj({
    id, loopId: id, pursuitId: nil(id), verdict: nil(verdict), verdictSummary: nil(s), waitingOnPerson: b,
    userId: id, organizationId: s, repositoryId: id, attemptNo: n, reseatCount: n,
    trigger: en('chat', 'schedule', 'manual'), threadId: nil(id), parentConversationId: nil(id),
    phase: runPhase, outcome: nil(runOutcome), briefSnapshot: s, maxRunSeconds: n,
    reportTimestampMs: integer, scheduledForMs: nil(integer), deadlineAtMs: nil(integer),
    startedAtMs: nil(integer), endedAtMs: nil(integer), version: n, createdAtMs: integer, updatedAtMs: integer,
  }, { isolationMode, sandboxProfile: nil(s), hostId: id })),
  nextCursor: nil(s),
}), decodeLoopRunPage);
const loopRun = decoded(obj({
  loop: obj(
    { id, name: s, goal: s, schedulePaused: b, pauseSource: nil(pauseSource), pauseReason: nil(s) },
    { isolationMode, sandboxProfile: nil(s), hostId: id },
  ),
  run: obj({
    id, number: n, pursuitId: id, phase: runPhase, outcome: nil(s), verdict: nil(verdict), startedAtMs: nil(integer),
    endedAtMs: nil(integer), resumedBy: nil(s),
  }, {
    isolationMode, sandboxProfile: nil(s), sandboxImageDigest: nil(s), sandboxContainerId: nil(s),
    sandboxExportState: nil(s), sandboxPatchPath: nil(s),
  }),
  pause: nil(obj({
    code: s, title: s, happened: s, issue: s, next: s, detail: nil(s), occurredAtMs: nil(integer),
    awaitingInput: b, question: nil(s),
  })),
  events: array(obj({ atMs: integer, kind: s, code: nil(s), text: s })),
  workspace: nil(obj({ threadId: id, branch: s, archived: b, conversationId: nil(s) })),
  resume: obj({ allowed: b, refusal: nil(s), messageRequired: b }), summary: nil(s), report: nil(s),
}), decodeLoopRunSnapshot);
const tokens = obj({
  uncachedInputTokens: n, cacheReadTokens: n, cacheWriteTokens: n, outputTokens: n, reasoningTokens: n,
});
export const notification = obj({
  id, shape: en('alert', 'event'), source: s, kind: s, severity: en('action', 'info'),
  subjectKind: s, subjectId: s, groupKey: nil(s), projectId: nil(s), reasonCode: nil(s),
  params: s, itemCount: n, occurredAtMs: integer, resolvedAtMs: nil(integer), readAtMs: nil(integer),
});
export const notificationSummary = obj({ unread: n, openBySource: dictionary(n) });

export const AUTH_EXEC_SCHEMAS = {
  ClerkFapiResponse: obj({ status: n, headers: array(tuple(s, s)), body: s }),
  ClerkSessionReceipt: obj({ authEpoch: n, becameSignedIn: b }),
  PublicUser: publicUser,
  WirePrincipal: obj({ user_id: id }, { user: nil(publicUser), organization_id: nil(s), organization_role: nil(s) }),
  ServiceError: serviceError,
  OrganizationBootstrapPayload: obj({
    state: en('ready', 'organization_required', 'organization_choice_required'), memberships: array(organization),
    // BootstrapView deliberately carries provider invitation JSON, not a Rust-owned shadow DTO.
    pending_invitations: array(json),
    active_organization: nil(organization), suggested_name: nil(s),
  }),
  LoopSummary: obj({
    loopId: id, repositoryId: id, repositoryName: s, name: s, goal: s,
    schedule: nil(obj({ times: array(s), weekdays: n, timezone: s })),
    state: en('enabled', 'paused'), timeLimitSeconds: n, nextDueAtMs: nil(integer), version: n,
    harnessId: nil(s), modelId: nil(s), effort: nil(s), planPolicy: en('none', 'agent'),
    deleteWorkspaceOnAchieved: b, planRef: nil(s), completedAtMs: nil(integer),
    pause: nil(obj({ source: pauseSource, reason: nil(s), pursuitId: nil(s) })),
    latestRunId: nil(s), latestRunPhase: nil(runPhase), latestRunNeedsHuman: b, latestRunVerdict: nil(s),
  }, { isolationMode, sandboxProfile: nil(s), hostId: id }),
  LoopRunDetail: loopRun,
  LoopRunListPage: loopRunHistory,
  NotificationRecord: notification,
  NotificationSummary: notificationSummary,
  UsageReport: obj({
    generatedAt: integer, lookbackDays: n, pricingAsOf: s,
    harnesses: array(obj({ harnessId: id, displayName: s, status: en('ok', 'partial', 'missing', 'failed') })),
    buckets: array(obj({ day: s, harnessId: id, model: s, tokens, costUsd: number, unpricedTokens: n })),
  }),
};
