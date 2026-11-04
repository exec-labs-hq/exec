import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import type { RunView, WorkerView } from '../../../orchestration/public.js';

export const SECRET = 'PRIVATE_TOOL_SENTINEL_S14';

export function item(id: string, sequence: number, kind: string, text: string | null,
  extra: Partial<HarnessLedgerItem> = {}): HarnessLedgerItem {
  return { id, sequence, kind, source: kind === 'user_message' ? 'user' : 'harness', turnId: 't',
    parentItemId: null, textContent: text, payloadJson: null, contentSha256: null, createdAt: 1,
    contentBlocks: [], contentBlocksTruncated: false, ...extra };
}

const block = (semanticType: string, storage: HarnessContentBlock['storage'], ordinal = 0): HarnessContentBlock => ({
  id: `${semanticType}-${ordinal}`, blockKey: semanticType, ordinal, contentModelVersion: 2, semanticType,
  relation: null, label: null, mediaType: null, revision: 1, storage, metadata: null, complete: true,
  contentSha256: null, byteCount: null });

const receipts = (ids: string[], state = 'starting') => ids.map((workerId) => ({ workerId, name: SECRET, path: `root/${SECRET}`, state }));

/** The actual Pi wrapper shape observed in the ledger. */
export function piDelegate(id: string, sequence: number, ids: string[], opts: { isError?: boolean } = {}): HarnessLedgerItem {
  const list = receipts(ids);
  const value = { content: [{ type: 'text', text: JSON.stringify({ receipts: list, secret: SECRET }) }],
    details: { execMcp: { isError: opts.isError === true, structuredContent: { receipts: list, totals: {} } } } };
  return item(id, sequence, 'activity', null, {
    payloadJson: JSON.stringify({ itemId: id, label: 'orchestration_delegate', status: 'completed', detail: SECRET }),
    contentBlocks: [block('tool.input', { kind: 'inline_text', text: SECRET }, 0), block('tool.output', { kind: 'inline_json', value }, 1)] });
}

/** Output spilled to an artifact: only the dedicated refs block survives inline. */
export function spilledDelegate(id: string, sequence: number, ids: string[]): HarnessLedgerItem {
  return item(id, sequence, 'activity', null, {
    payloadJson: JSON.stringify({ itemId: id, label: 'orchestration_delegate', status: 'completed' }),
    contentBlocks: [block('tool.output', { kind: 'artifact', artifactId: 'art-1' }, 1),
      block('personal.delegation.refs', { kind: 'inline_json', value: { workerIds: ids } }, 20)] });
}

export function worker(id: string, parent: string | null, extra: Partial<WorkerView> = {}): WorkerView {
  return { id, parentWorkerId: parent, role: parent ? 'worker' : 'orchestrator', headline: null, roleId: 'role', roleName: 'Role',
    planner: false, title: `Title ${id}`, mutationCapability: 'read_only', liveness: 'working', generation: 1,
    interfaceMode: 'managed', harnessId: null, modelId: null, conversationId: null, lastActivity: null, latestReport: null,
    lastEventAtMs: 0, startedAtMs: null, endedAtMs: null, mayHaveMutated: false, failureCode: null, holdsWriteLease: false,
    openQuestions: 0, ...extra };
}

export function run(workers: WorkerView[], conversationId = 'chat', extra: Partial<RunView> = {}): RunView {
  return { runId: 'run', threadId: 'thread', parentConversationId: conversationId, parentTitle: 'Chat', createdAtMs: 0,
    planDecision: null, workers, ...extra };
}
