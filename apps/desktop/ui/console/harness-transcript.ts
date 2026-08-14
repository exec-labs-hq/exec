import type {
  HarnessContentBlock,
  HarnessLedgerItem,
  HarnessLedgerTurn,
} from '../shared/ipc.js';
import type { ThreadActivityEntry, ThreadActivityStatus } from './turnlog/ThreadPrimitives.js';

export type HarnessTurnStatus = 'working' | 'completed' | 'interrupted' | 'failed' | 'cancelled';

export interface TurnDeltaTail {
  conversationId: string;
  execTurnId: string;
  baselineAssistantSequence: number;
  text: string;
}

export const MAX_DELTA_TAIL_BYTES = 256 * 1024;

export type ArtifactPresentation = 'text' | 'image' | 'binary';

export function artifactPresentation(mediaType: string | null): ArtifactPresentation {
  const normalized = mediaType?.toLowerCase() ?? '';
  if (normalized.startsWith('image/')) return 'image';
  if (
    normalized.startsWith('text/')
    || normalized.includes('json')
    || normalized.includes('xml')
    || normalized.includes('javascript')
    || normalized.includes('typescript')
    || normalized.includes('yaml')
  ) return 'text';
  return 'binary';
}

export function artifactFileName(label: string, mediaType: string | null): string {
  const presentation = artifactPresentation(mediaType);
  const subtype = mediaType?.split('/')[1]?.split(/[;+]/)[0]?.replace(/[^a-z0-9]/gi, '');
  const extension = presentation === 'text' ? 'txt' : subtype || 'bin';
  return `${label}.${extension}`;
}

export function appendTurnDeltaTail(tail: TurnDeltaTail, delta: string): TurnDeltaTail {
  const combined = `${tail.text}${delta}`;
  const encoder = new TextEncoder();
  const encoded = encoder.encode(combined);
  if (encoded.byteLength <= MAX_DELTA_TAIL_BYTES) {
    return { ...tail, text: combined };
  }
  let start = encoded.byteLength - MAX_DELTA_TAIL_BYTES;
  while (start < encoded.byteLength && (encoded[start]! & 0b1100_0000) === 0b1000_0000) {
    start += 1;
  }
  return { ...tail, text: new TextDecoder().decode(encoded.subarray(start)) };
}

type TurnDeltaTailEvent =
  | {
    kind: 'message_completed';
    conversationId: string;
    execTurnId: string;
    newestAssistantSequence: number;
  }
  | {
    kind: 'ledger_loaded';
    conversationId: string;
    execTurnId: string;
    newestAssistantSequence: number;
  };

export function createTurnDeltaTail(input: TurnDeltaTail): TurnDeltaTail {
  return { ...input };
}

export function advanceTurnDeltaTail(
  tail: TurnDeltaTail | null,
  event: TurnDeltaTailEvent,
): TurnDeltaTail | null {
  if (!tail || tail.conversationId !== event.conversationId || tail.execTurnId !== event.execTurnId) {
    return tail;
  }
  if (event.kind === 'ledger_loaded' && event.newestAssistantSequence > tail.baselineAssistantSequence) {
    return null;
  }
  return tail;
}

export function newestAssistantSequence(items: HarnessLedgerItem[], execTurnId: string): number {
  return items.reduce(
    (latest, item) => item.turnId === execTurnId && item.kind === 'assistant_message'
      ? Math.max(latest, item.sequence)
      : latest,
    0,
  );
}

export function turnOutcome(status: HarnessTurnStatus, incomplete: boolean): string {
  if (incomplete && status === 'completed') return 'Some conversation output is not saved.';
  switch (status) {
    case 'completed': return 'Task completed';
    case 'interrupted': return 'Task stopped';
    case 'failed': return 'Task could not finish';
    case 'cancelled': return 'Task cancelled';
    case 'working': return 'Working';
  }
}

export interface FormattedTurnOutcome {
  primary: string;
  secondary?: string;
  tone: 'muted' | 'danger';
}

/** The only formatter allowed to compose execution outcome with saved-output truth. */
export function formatTurnOutcome(
  terminalState: HarnessLedgerTurn['terminalState'],
  outputDisposition: HarnessLedgerTurn['outputDisposition'],
): FormattedTurnOutcome | null {
  if (!terminalState) return null;
  if (terminalState === 'completed') {
    switch (outputDisposition) {
      case 'partial':
        return { primary: 'Task finished, but some saved output is incomplete.', tone: 'muted' };
      case 'missing':
        return { primary: 'Task finished, but some conversation output is missing.', tone: 'muted' };
      case 'unverified_empty':
        return { primary: 'Task finished without a saved written response.', tone: 'muted' };
      case 'present':
      case 'recovered':
      case 'intentionally_empty':
      case null:
        return { primary: 'Task completed', tone: 'muted' };
    }
  }
  const primary = terminalState === 'failed'
    ? 'Task could not finish'
    : terminalState === 'interrupted'
      ? 'Task stopped'
      : 'Task cancelled';
  const secondary = outputDisposition === 'partial'
    ? 'Some saved output is incomplete.'
    : outputDisposition === 'missing'
      ? 'Some conversation output is missing.'
      : outputDisposition === 'unverified_empty'
        ? 'No saved written response was observed.'
        : undefined;
  return { primary, ...(secondary ? { secondary } : {}), tone: 'danger' };
}

export type HarnessTranscriptRow =
  | { kind: 'item'; item: HarnessLedgerItem }
  | { kind: 'activity_run'; items: HarnessLedgerItem[]; activities: ThreadActivityEntry[] };

export interface HarnessTranscriptTurn {
  kind: 'turn';
  id: string;
  userItem?: HarnessLedgerItem;
  rows: HarnessTranscriptRow[];
  projection?: HarnessLedgerTurn;
  status?: HarnessTurnStatus;
}

export interface HarnessTranscriptStandalone {
  kind: 'standalone';
  item: HarnessLedgerItem;
}

export type HarnessTranscriptEntry = HarnessTranscriptTurn | HarnessTranscriptStandalone;

export interface GenericContentFallback {
  label: string;
  semanticType: string;
  relation?: string;
  metadataKeys: string[];
  localOutput: boolean;
  complete: boolean;
}

/** A body-free, forward-compatible projection for semantics this build does not know. */
export function genericContentFallback(block: HarnessContentBlock): GenericContentFallback {
  return {
    label: block.label?.trim() || 'Saved content',
    semanticType: block.semanticType,
    ...(block.relation ? { relation: block.relation } : {}),
    metadataKeys: Object.keys(block.metadata ?? {}).sort().slice(0, 8),
    localOutput: block.storage.kind === 'artifact',
    complete: block.complete,
  };
}

const INSPECTABLE_SEMANTIC_TYPES = new Set([
  'file.change',
  'file.changes',
  'source.reference',
  'image.path',
  'plan.text',
  'tool.exit',
  'tool.identity',
  'tool.input',
  'tool.output',
  'web.search.query',
]);

/** Exact bounded content for semantics whose presentation contract this build understands. */
export function inspectableContent(block: HarnessContentBlock): string | null {
  const known = INSPECTABLE_SEMANTIC_TYPES.has(block.semanticType)
    || block.semanticType.startsWith('assistant.')
    || block.semanticType.startsWith('process.')
    || block.semanticType.startsWith('tool.')
    || block.semanticType.startsWith('tool.input.')
    || block.semanticType.startsWith('tool.output.');
  if (!known) return null;
  switch (block.storage.kind) {
    case 'inline_text':
      return block.storage.text;
    case 'inline_json':
      return JSON.stringify(block.storage.value, null, 2);
    case 'reference': {
      const target = block.storage.target;
      if (target.kind === 'file') return target.path;
      if (target.kind === 'url') return target.url;
      if (target.kind === 'source') {
        return `${target.path}:${target.line}${target.column ? `:${target.column}` : ''}`;
      }
      return 'Reference is unavailable';
    }
    case 'artifact':
      return null;
  }
}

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
