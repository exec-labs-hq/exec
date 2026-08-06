import type { HarnessLedgerItem } from '../shared/ipc.js';
import type { ThreadActivityEntry, ThreadActivityStatus } from './turnlog/ThreadPrimitives.js';

export type HarnessTurnStatus = 'working' | 'completed' | 'interrupted' | 'failed' | 'cancelled';

export interface HarnessTranscriptTurn {
  kind: 'turn';
  id: string;
  userItem?: HarnessLedgerItem;
  activities: ThreadActivityEntry[];
  contentItems: HarnessLedgerItem[];
  status?: HarnessTurnStatus;
}

export interface HarnessTranscriptStandalone {
  kind: 'standalone';
  item: HarnessLedgerItem;
}

export type HarnessTranscriptEntry = HarnessTranscriptTurn | HarnessTranscriptStandalone;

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
  return metadata?.failure?.message ?? 'This coding task could not finish.';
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
export function buildHarnessTranscript(items: HarnessLedgerItem[]): HarnessTranscriptEntry[] {
  const entries: HarnessTranscriptEntry[] = [];
  const turns = new Map<string, HarnessTranscriptTurn>();
  const activityIndexes = new Map<string, Map<string, number>>();

  for (const item of [...items].sort((left, right) => left.sequence - right.sequence)) {
    if (!item.turnId) {
      if (isVisibleStandalone(item)) entries.push({ kind: 'standalone', item });
      continue;
    }

    let turn = turns.get(item.turnId);
    if (!turn) {
      turn = { kind: 'turn', id: item.turnId, activities: [], contentItems: [] };
      turns.set(item.turnId, turn);
      activityIndexes.set(item.turnId, new Map());
      entries.push(turn);
    }

    if ((item.kind === 'user_message' || item.kind === 'command') && !turn.userItem) {
      turn.userItem = item;
      continue;
    }

    const activity = parseHarnessActivity(item);
    if (activity) {
      const indexes = activityIndexes.get(item.turnId)!;
      const existing = indexes.get(activity.id);
      if (existing === undefined) {
        indexes.set(activity.id, turn.activities.length);
        turn.activities.push(activity);
      } else {
        turn.activities[existing] = { ...turn.activities[existing], ...activity };
      }
      continue;
    }

    const status = turnStatus(item);
    if (status) {
      turn.status = status;
      continue;
    }

    if (isVisibleStandalone(item)) turn.contentItems.push(item);
  }

  return entries;
}
