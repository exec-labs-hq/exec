import { describe, expect, test } from 'vitest';
import goldens from './dto-goldens.json' with { type: 'json' };
import { DTO_SCHEMAS, validateCommandResponse, validateGoldenShape } from './dto-validators.js';
import { validateEventPayload } from './event-map.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

describe('strict command and event payload contracts', () => {
  test('every committed golden has an explicit schema', () => {
    expect(Object.keys(DTO_SCHEMAS).sort()).toEqual(Object.keys(goldens).sort());
  });
  test.each(Object.entries(goldens))('accepts the complete canonical %s DTO', (key, value) => {
    validateGoldenShape(key as keyof typeof goldens, value);
  });

  test.each(Object.entries(goldens))('rejects nonobjects and unknown properties for %s', (key, value) => {
    expect(() => validateGoldenShape(key as keyof typeof goldens, null)).toThrow();
    expect(() => validateGoldenShape(key as keyof typeof goldens, { ...value, extra: true })).toThrow();
  });

  test('nullable and provider JSON branches admit valid non-golden values', () => {
    validateGoldenShape('MemoryCandidateDetail', {
      ...goldens.MemoryCandidateDetail,
      candidate: { ...goldens.MemoryCandidateDetail.candidate, scope_id: null, scores: { total: 90 } },
    });
    validateGoldenShape('TrajectoryDetail', { trajectory: null, events: [], next_cursor: 'next-page' });
    validateGoldenShape('WirePrincipal', { user_id: 'user_1' });
    validateGoldenShape('NotificationSummary', { unread: 0, openBySource: {} });
    validateGoldenShape('OrganizationBootstrapPayload', {
      state: 'organization_required', active_organization: null, suggested_name: null,
      memberships: [], pending_invitations: [{ id: 'inv-1', custom: true }],
    });
  });

  test.each([
    ['MemoryOverview', 'sync_state'], ['MemoryOverview', 'last_successful_sync_at'],
    ['TrajectoryDetail', 'trajectory'], ['TrajectoryDetail', 'next_cursor'],
    ['OrchestrationThreadContext', 'receipts'], ['OrchestrationThreadContext', 'wakesPausedAtMs'],
    ['OrganizationBootstrapPayload', 'active_organization'], ['OrganizationBootstrapPayload', 'suggested_name'],
  ] as const)('requires serialized nullable field %s.%s', (key, field) => {
    const value = structuredClone(goldens[key]);
    Reflect.deleteProperty(value, field);
    expect(() => validateGoldenShape(key, value)).toThrow();
  });

  test.each([
    ['sync_clerk_session', { authEpoch: null, becameSignedIn: 'false' }],
    ['clerk_fapi_request', { status: 200, body: '{}', headers: [['content-type', 4]] }],
    ['memory_candidate_get', { candidate: null, evidence: 42 }],
    ['plan_board_list', { project_name: 'repo', items: 'invalid', truncated: false }],
    ['exec_notification_summary', { unread: 0, openBySource: { loops: 'one' } }],
  ])('rejects wrong field types for %s', (command, value) => {
    expect(() => validateCommandResponse(command as string, value)).toThrow();
  });

  test('rejects missing nested properties and invalid nested enum variants', () => {
    const board = structuredClone(goldens.PlanBoardSnapshot);
    Reflect.deleteProperty(board.items[0]!.files[0]!, 'revision');
    expect(() => validateCommandResponse('plan_board_list', board)).toThrow();
    const invalidKindBoard = structuredClone(goldens.PlanBoardSnapshot);
    invalidKindBoard.items[0]!.files[0]!.kind = 'plan';
    expect(() => validateCommandResponse('plan_board_list', invalidKindBoard)).toThrow();
    expect(() => validateCommandResponse('plan_file_read', { text: 42 })).toThrow();
    expect(() => validateCommandResponse('review_plan_list', { reports: 'invalid' })).toThrow();
    const candidate = structuredClone(goldens.MemoryCandidateDetail);
    candidate.candidate.status = 'unknown';
    expect(() => validateCommandResponse('memory_candidate_get', candidate)).toThrow();
    const run = structuredClone(goldens.LoopRunDetail);
    run.run.phase = 'unknown';
    expect(() => validateCommandResponse('loop_run_get', run)).toThrow();
    const tree = structuredClone(goldens.OrchestrationThreadContext);
    tree.workers[0]!.liveness = 'unknown';
    expect(() => validateCommandResponse('orchestration_get_thread', tree)).toThrow();
  });

  test('rejects unknown keys and nested nonnullable nulls', () => {
    expect(() => validateCommandResponse('sync_clerk_session', {
      ...goldens.ClerkSessionReceipt, unknown: true,
    })).toThrow();
    const board = structuredClone(goldens.PlanBoardSnapshot);
    Reflect.set(board.items[0]!, 'files', null);
    expect(() => validateCommandResponse('plan_board_list', board)).toThrow();
  });

  const history = { revision: 1, canUndo: true, canRedo: false, undoLabel: 'Move', redoLabel: null };
  test('accepts native Studio event payloads', () => {
    validateEventPayload('studio://catalog-changed', { threadId: 'owned-thread' });
    validateEventPayload('studio://sync', {
      projectId: 'cp_test', update: 'AA==', clientId: 'client-1',
      origin: { actor: 'person:user_1', label: 'Move', clientId: 'client-1' },
    });
    validateEventPayload('studio://sync', {
      projectId: 'cp_test', update: 'AA==',
      origin: { actor: 'agent:canvas-e2e', label: 'Edit drawing', drawingPageId: 'page-1', drawingTitle: false },
    });
    validateEventPayload('studio://history', { projectId: 'cp_test', clientId: 'client-1', history });
    validateEventPayload('studio://conflict', {
      projectId: 'cp_test', conflict: { externalChangedFiles: ['pages/001-page-1.jsonl'], mergeConflicts: [] },
    });
  });

  test.each([
    ['studio://catalog-changed', {}],
    ['studio://catalog-changed', { threadId: 'owned-thread', title: 'Private title' }],
    ['studio://sync', {}],
    ['studio://sync', { projectId: 'cp_test', update: 'AA==', origin: { actor: 'person:user_1', label: null } }],
    ['studio://sync', {
      projectId: 'cp_test', update: 'AA==', clientId: 'client-1',
      origin: { actor: 'person:user_1', label: 'Move', clientId: 'client-2' },
    }],
    ['studio://sync', {
      projectId: 'cp_test', update: 'AA==',
      origin: { actor: 'agent:canvas-e2e', label: 'Edit drawing', drawingPageId: 'page-1', drawingTitle: 'yes' },
    }],
    ['studio://history', { projectId: 'cp_test', clientId: null, history }],
    ['studio://history', { projectId: 'cp_test', clientId: 'client-1', history: { ...history, canUndo: null } }],
    ['studio://conflict', { projectId: 'cp_test', conflict: { externalChangedFiles: [42], mergeConflicts: [] } }],
    ['studio://conflict', {
      projectId: 'cp_test', conflict: { externalChangedFiles: [], mergeConflicts: [{ pageId: 'p', file: '../secret' }] },
    }],
    ['harness:event', { eventId: 'e', sequence: 1, event: {} }],
    ['harness:event', { eventId: 'e', sequence: 1, sessionId: null, at: 1, event: { kind: 'unknown' } }],
    ['harness:event', { eventId: 'e', sequence: 1, sessionId: null, at: 1, event: { kind: 'message_completed' } }],
    ['service:health', { service: 'core', state: 'unknown', message: 'Wait', retryable: true }],
    ['voice:transcript', { messageId: 'm', text: 'hello', createdAt: null }],
  ])('rejects malformed %s event', (event, payload) => {
    expect(() => validateEventPayload(event as string, payload)).toThrow();
  });

  test('the actual host validates broadcasts and targeted Studio events before delivery', async () => {
    const host = new PlaywrightTauriHost();
    try {
      await expect(host.emit('studio://sync', {})).rejects.toThrow();
      await expect(host.emitTo('console', 'studio://history', {})).rejects.toThrow();
      await expect(host.emit('studio://conflict', { projectId: 'cp_test', conflict: null })).rejects.toThrow();
    } finally {
      await host.dispose();
    }
  });
});
