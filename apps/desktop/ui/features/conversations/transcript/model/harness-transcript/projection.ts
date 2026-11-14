import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import { isReasoningItem, reasoningText } from '../reasoning.js';
import type { ThreadActivityEntry, ThreadActivityStatus } from '../thread-primitives.js';
import { safeHarnessErrorCopy } from './error-copy.js';
import type {
  HarnessTranscriptEntry,
  HarnessTranscriptTurn,
  HarnessTurnStatus,
} from './contracts.js';

interface ActivityPayload {
  itemId?: string;
  detail?: string;
  label?: string | null;
  semanticType?: string;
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
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  return 'working';
}

/**
 * The name shown on a row. A stored label can be blank (older OpenCode MCP
 * calls), and `??` keeps a blank, so a nameless row showed only its argument.
 * The fallback names the kind of item rather than claiming it is still running.
 */
function activityLabel(label: string | null | undefined, semanticType: string | undefined): string {
  const text = label?.trim();
  if (text) return text;
  return semanticType?.startsWith('tool.') ? 'Tool call' : 'Activity';
}

export function parseHarnessActivity(item: HarnessLedgerItem): ThreadActivityEntry | null {
  // Reasoning is stored as activity but is never a tool step.
  if (item.kind !== 'activity' || isReasoningItem(item)) return null;
  const metadata = payload<ActivityPayload>(item);
  return {
    id: metadata?.itemId ?? item.id,
    label: activityLabel(metadata?.label, metadata?.semanticType),
    detail: metadata?.detail,
    status: activityStatus(metadata?.status),
  };
}

export function harnessErrorMessage(item: HarnessLedgerItem): string {
  const metadata = payload<{ failure?: { message?: unknown } }>(item);
  const fromPayload = typeof metadata?.failure?.message === 'string'
    ? metadata.failure.message.trim()
    : '';
  const fromText = typeof item.textContent === 'string' ? item.textContent.trim() : '';
  return safeHarnessErrorCopy(fromPayload || fromText);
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

    if (isReasoningItem(item)) {
      // A reserved item has no text yet; its live tail shows the reasoning until it is saved.
      if (reasoningText(item) !== '') turn.rows.push({ kind: 'reasoning', item });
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

  // A turn that has ended must never render an activity that is still spinning.
  // A vendor can strand a tool call (e.g. a hung native sub-agent) as working
  // even on its own completion frame, so we derive the item's terminal state
  // from the turn's, rather than trusting the last per-item status alone. The
  // durable store enforces the same invariant; this keeps the live view honest
  // without waiting for a refetch.
  for (const turn of turns.values()) {
    const settled = terminalActivityStatus(turn.status);
    if (!settled) continue;
    for (const row of turn.rows) {
      if (row.kind !== 'activity_run') continue;
      row.activities = row.activities.map((activity) =>
        activity.status === 'working' ? { ...activity, status: settled } : activity,
      );
    }
  }

  return entries;
}

/** The activity status a still-working row inherits once its turn has ended. */
function terminalActivityStatus(status?: HarnessTurnStatus): ThreadActivityStatus | null {
  switch (status) {
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'interrupted':
    case 'cancelled': return 'cancelled';
    default: return null;
  }
}

/** A stable key for one transcript entry, whichever shape it has. */
export function transcriptEntryKey(entry: HarnessTranscriptEntry): string {
  return entry.kind === 'turn' ? entry.id : entry.item.id;
}
