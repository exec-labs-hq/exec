import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import { errorMessage } from '../../../../../platform/tauri/operations.js';
import type { ThreadActivityEntry, ThreadActivityStatus } from '../thread-primitives.js';
import type {
  HarnessTranscriptEntry,
  HarnessTranscriptTurn,
  HarnessTurnStatus,
} from './contracts.js';

interface ActivityPayload {
  itemId?: string;
  detail?: string;
  label?: string;
  status?: string;
}

interface TurnPayload {
  kind?: string;
  status?: string;
}

function payload<T>(item: HarnessLedgerItem): T | null {
  if (!item.payloadJson) return null;
  try {
    return JSON.parse(item.payloadJson) as T;
  } catch {
    return null;
  }
}

function activityStatus(status?: string): ThreadActivityStatus {
  if (status === 'succeeded') return 'completed';
  if (status === 'failed' || status === 'cancelled') return 'failed';
  return 'working';
}

export function parseHarnessActivity(item: HarnessLedgerItem): ThreadActivityEntry | null {
  if (item.kind !== 'activity') return null;
  const metadata = payload<ActivityPayload>(item);
  return {
    id: metadata?.itemId ?? item.id,
    label: metadata?.label ?? 'Working',
    detail: metadata?.detail,
    status: activityStatus(metadata?.status),
  };
}

export function harnessErrorMessage(item: HarnessLedgerItem): string {
  const metadata = payload<{ failure?: { message?: string } }>(item);
  return errorMessage(metadata?.failure, 'This coding task could not finish.');
}

function turnStatus(item: HarnessLedgerItem): HarnessTurnStatus | undefined {
  if (item.kind !== 'state') return undefined;
  const metadata = payload<TurnPayload>(item);
  if (metadata?.kind !== 'turn') return undefined;
  switch (metadata.status) {
    case 'started': return 'working';
    case 'completed': return 'completed';
    case 'interrupted': return 'interrupted';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
    default: return undefined;
  }
}

function isVisibleStandalone(item: HarnessLedgerItem): boolean {
  return item.kind === 'user_message'
    || item.kind === 'assistant_message'
    || item.kind === 'command'
    || item.kind === 'activity'
    || item.kind === 'approval_request'
    || item.kind === 'question'
    || item.kind === 'error';
}

/** Convert the append-only ledger into stable, harness-neutral turns for rendering. */
export function buildHarnessTranscript(
  items: HarnessLedgerItem[],
  projections: HarnessLedgerTurn[] = [],
): HarnessTranscriptEntry[] {
  const entries: HarnessTranscriptEntry[] = [];
  const turns = new Map<string, HarnessTranscriptTurn>();
  const projectionById = new Map(projections.map((turn) => [turn.id, turn]));
  const turnByUserItem = new Map(projections.map((turn) => [turn.userItemId, turn.id]));

  for (const item of [...items].sort((left, right) => left.sequence - right.sequence)) {
    const turnId = item.turnId ?? turnByUserItem.get(item.id);
    if (!turnId) {
      if (isVisibleStandalone(item)) entries.push({ kind: 'standalone', item });
      continue;
    }

    let turn = turns.get(turnId);
    if (!turn) {
      turn = {
        kind: 'turn',
        id: turnId,
        rows: [],
        projection: projectionById.get(turnId),
      };
      turns.set(turnId, turn);
      entries.push(turn);
    }

    if ((item.kind === 'user_message' || item.kind === 'command') && !turn.userItem) {
      turn.userItem = item;
      continue;
    }

    const activity = parseHarnessActivity(item);
    if (activity) {
      const last = turn.rows.at(-1);
      if (last?.kind === 'activity_run') {
        const existing = last.activities.findIndex((entry) => entry.id === activity.id);
        if (existing >= 0) {
          last.activities[existing] = { ...last.activities[existing], ...activity };
          last.items[existing] = item;
        } else {
          last.items.push(item);
          last.activities.push(activity);
        }
      } else {
        turn.rows.push({ kind: 'activity_run', items: [item], activities: [activity] });
      }
      continue;
    }

    const status = turnStatus(item);
    if (status) {
      turn.status = status;
      continue;
    }

    if (isVisibleStandalone(item)) turn.rows.push({ kind: 'item', item });
  }

  return entries;
}

/** A stable key for one transcript entry, whichever shape it has. */
export function transcriptEntryKey(entry: HarnessTranscriptEntry): string {
  return entry.kind === 'turn' ? entry.id : entry.item.id;
}
