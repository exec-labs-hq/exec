import type {
  HarnessContentBlock,
  HarnessLedgerItem,
  HarnessLedgerTurn,
} from '../shared/ipc.js';
import type { ThreadActivityEntry, ThreadActivityStatus } from './turnlog/ThreadPrimitives.js';
import { errorMessage } from '../shared/operations.js';

export type HarnessTurnStatus = 'working' | 'completed' | 'interrupted' | 'failed' | 'cancelled';

/**
 * Assistant text being streamed for one message that is not yet saved.
 *
 * Keyed by the message, not by the turn. One turn can contain several assistant
 * messages - Pi routinely writes one, calls a tool, then writes another - and a
 * single tail per turn appended the second message onto the first until the
 * ledger caught up, then cleared both.
 */
export interface TurnDeltaTail {
  conversationId: string;
  execTurnId: string;
  /** The harness item this text belongs to. The stored record carries the same id. */
  itemId: string;
  baselineAssistantSequence: number;
  text: string;
  /**
   * UTF-8 size of `text`, carried rather than recomputed.
   *
   * Re-encoding the whole tail on every fragment made a long answer quadratic,
   * on the render path, while the agent was still typing.
   */
  bytes: number;
}

export const MAX_DELTA_TAIL_BYTES = 256 * 1024;
/** How many unsaved messages may be shown at once before the oldest is dropped. */
export const MAX_VISIBLE_DELTA_TAILS = 8;
export const LIVE_TAIL_THRESHOLD_PX = 80;

/**
 * Resolve whether the transcript should keep following its live tail after a
 * scroll event.
 *
 * The scroll event emitted while the renderer aligns the tail is not a user
 * decision to read older history. Keeping that distinction here gives the
 * view a deterministic seam for the browser timing that caused live output to
 * be hidden behind the pending-update control.
 */
export function nextTranscriptLiveTailState(
  wasFollowingLiveTail: boolean,
  programmaticFollowInProgress: boolean,
  metrics: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
): boolean {
  if (programmaticFollowInProgress) return wasFollowingLiveTail;
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < LIVE_TAIL_THRESHOLD_PX;
}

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
  const encoder = new TextEncoder();
  const addedBytes = encoder.encode(delta).byteLength;
  const combined = `${tail.text}${delta}`;
  const bytes = tail.bytes + addedBytes;
  // The common path costs the fragment, not the answer so far.
  if (bytes <= MAX_DELTA_TAIL_BYTES) return { ...tail, text: combined, bytes };

  const encoded = encoder.encode(combined);
  let start = encoded.byteLength - MAX_DELTA_TAIL_BYTES;
  while (start < encoded.byteLength && (encoded[start]! & 0b1100_0000) === 0b1000_0000) {
    start += 1;
  }
  const trimmed = new TextDecoder().decode(encoded.subarray(start));
  return { ...tail, text: trimmed, bytes: encoded.byteLength - start };
}

export function newestAssistantSequence(items: HarnessLedgerItem[], execTurnId: string): number {
  return items.reduce(
    (latest, item) => item.turnId === execTurnId && item.kind === 'assistant_message'
      ? Math.max(latest, item.sequence)
      : latest,
    0,
  );
}

export function createTurnDeltaTail(input: Omit<TurnDeltaTail, 'bytes'>): TurnDeltaTail {
  return { ...input, bytes: new TextEncoder().encode(input.text).byteLength };
}

/** One streamed fragment, as the transcript view receives it. */
export interface DeltaFragment {
  execTurnId: string;
  itemId: string;
  text: string;
}

/**
 * Fold a batch of streamed fragments into the visible tails.
 *
 * Batching is why this is a pure function over an array: the view collects
 * fragments as they arrive and commits them on a frame boundary, so a fast
 * agent produces one render rather than one render per fragment.
 */
export function applyDeltaFragments(
  tails: readonly TurnDeltaTail[],
  conversationId: string,
  fragments: readonly DeltaFragment[],
  baselineFor: (fragment: DeltaFragment) => number,
): TurnDeltaTail[] {
  let next = [...tails];
  for (const fragment of fragments) {
    const index = next.findIndex(
      (tail) => tail.conversationId === conversationId
        && tail.execTurnId === fragment.execTurnId
        && tail.itemId === fragment.itemId,
    );
    if (index >= 0) {
      next[index] = appendTurnDeltaTail(next[index]!, fragment.text);
      continue;
    }
    next.push(createTurnDeltaTail({
      conversationId,
      execTurnId: fragment.execTurnId,
      itemId: fragment.itemId,
      baselineAssistantSequence: baselineFor(fragment),
      text: fragment.text,
    }));
    // Tails are retired as their saved records load. This bound only matters if
    // that stops happening, and an unbounded list on the render path is worse
    // than losing the oldest unsaved fragment.
    if (next.length > MAX_VISIBLE_DELTA_TAILS) next = next.slice(-MAX_VISIBLE_DELTA_TAILS);
  }
  return next;
}

/**
 * Native ids of the assistant messages already saved in this page of history.
 *
 * The id lives in the item payload because that is where the ledger records the
 * harness's own item id, for both transcript generations.
 */
export function savedAssistantItemIds(items: HarnessLedgerItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'assistant_message' || !item.payloadJson) continue;
    try {
      const payload = JSON.parse(item.payloadJson) as { itemId?: unknown };
      if (typeof payload.itemId === 'string' && payload.itemId !== '') ids.add(payload.itemId);
    } catch {
      // A row we cannot read cannot retire a tail by id; the sequence rule below
      // still covers it.
    }
  }
  return ids;
}

/**
 * Which streamed messages are still worth showing.
 *
 * A tail is retired the moment its own saved record loads - exact reconciliation
 * by item id, so one message's arrival can no longer erase another's live text.
 * The sequence rule is kept only for rows that carry no id, such as history
 * written before items were identified, so those cannot strand a tail forever.
 */
export function visibleDeltaTails(
  tails: readonly TurnDeltaTail[],
  items: HarnessLedgerItem[],
  conversationId: string,
): TurnDeltaTail[] {
  const saved = savedAssistantItemIds(items);
  return tails.filter((tail) => {
    if (tail.conversationId !== conversationId) return false;
    if (saved.has(tail.itemId)) return false;
    if (saved.size > 0) return true;
    return newestAssistantSequence(items, tail.execTurnId) <= tail.baselineAssistantSequence;
  });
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
