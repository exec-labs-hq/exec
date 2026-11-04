/**
 * A vendor-neutral projection of any coding-agent tool or activity payload.
 *
 * Coding agents own their event streams, and those shapes change without notice.
 * Rather than enumerate every vendor field - which silently drops whatever we
 * have not yet learned - this projects an arbitrary payload into four durable
 * slots: identity, input, output, and details. The slot keys are generic hints,
 * not vendor names, and anything unrecognized is forwarded verbatim as details.
 * A field we have never seen therefore still reaches the reader, and a new event
 * type needs no code.
 *
 * The projection is pure and bounded; block sizing and artifact spill are
 * handled by the shared `prepareJsonBlock` / `prepareTextBlock` helpers.
 */
import {
  prepareJsonBlock,
  prepareTextBlock,
  type PreparedContentBlock,
} from './transcriptV2.js';
import { delegationRefsBlocks } from './delegationRefs.js';

/** Generic argument-carrying keys, in the order a reader would expect one. */
const INPUT_KEYS = [
  'input', 'args', 'arguments', 'params', 'parameters', 'request', 'prompt', 'query', 'command',
] as const;

/** Generic result-carrying keys, in priority order. */
const OUTPUT_KEYS = [
  'output', 'result', 'response', 'aggregatedOutput', 'text', 'error',
] as const;

/** Keys that name the thing rather than its arguments or result. */
const IDENTITY_KEYS = ['tool', 'server'] as const;

/** Transport and identity bookkeeping that is never content. */
const METADATA_KEYS = new Set<string>([
  'id', 'itemId', 'type', 'status', 'turnId', 'threadId', 'sessionId', 'callId',
]);

/**
 * Stable per-slot ordinals. A block's ordinal must not move between the started
 * and completed revisions of the same item, or the ledger quarantines the turn.
 * Slots may appear or stay absent across revisions, but never trade places.
 */
const SLOT_ORDINAL = { input: 0, identity: 2, output: 4, details: 8 } as const;

export interface UniversalToolProjection {
  identity: Record<string, unknown> | null;
  input: { key: string; value: unknown } | null;
  output: { key: string; value: unknown } | null;
  details: Record<string, unknown> | null;
}

/** A value worth showing: present and not an empty container. */
function isMeaningful(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  return true;
}

/** Project an arbitrary tool/activity payload into the four universal slots. */
export function projectUniversalTool(raw: Record<string, unknown>): UniversalToolProjection {
  const consumed = new Set<string>();

  const identity: Record<string, unknown> = {};
  for (const key of IDENTITY_KEYS) {
    if (isMeaningful(raw[key])) {
      identity[key] = raw[key];
      consumed.add(key);
    }
  }

  const firstMeaningful = (keys: readonly string[]): { key: string; value: unknown } | null => {
    for (const key of keys) {
      if (consumed.has(key)) continue;
      if (isMeaningful(raw[key])) {
        consumed.add(key);
        return { key, value: raw[key] };
      }
    }
    return null;
  };

  const input = firstMeaningful(INPUT_KEYS);
  const output = firstMeaningful(OUTPUT_KEYS);

  const details: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (consumed.has(key) || METADATA_KEYS.has(key) || !isMeaningful(value)) continue;
    details[key] = value;
  }

  return {
    identity: Object.keys(identity).length > 0 ? identity : null,
    input,
    output,
    details: Object.keys(details).length > 0 ? details : null,
  };
}

/** A string renders as text; anything structured renders as JSON. */
function slotBlock(
  blockKey: string,
  semanticType: string,
  value: unknown,
  revision: number,
  ordinal: number,
  label: string,
  relation?: string,
): PreparedContentBlock {
  return typeof value === 'string'
    ? prepareTextBlock(blockKey, semanticType, value, revision, ordinal, label, relation)
    : prepareJsonBlock(blockKey, semanticType, value, revision, ordinal, label, relation);
}

/**
 * Turn an arbitrary payload into the durable content blocks the transcript
 * renders. Emits only the slots that carry something, each at its fixed ordinal.
 */
export function universalToolBlocks(
  raw: Record<string, unknown>,
  revision: number,
): PreparedContentBlock[] {
  const projection = projectUniversalTool(raw);
  const blocks: PreparedContentBlock[] = [];
  if (projection.identity) {
    blocks.push(prepareJsonBlock(
      'tool', 'tool.identity', projection.identity, revision, SLOT_ORDINAL.identity, 'Tool',
    ));
  }
  if (projection.input) {
    blocks.push(slotBlock(
      'input', 'tool.input', projection.input.value, revision, SLOT_ORDINAL.input, 'Input',
    ));
  }
  if (projection.output) {
    blocks.push(slotBlock(
      'output', 'tool.output', projection.output.value, revision, SLOT_ORDINAL.output, 'Output',
      'tool_output',
    ));
  }
  if (projection.details) {
    blocks.push(prepareJsonBlock(
      'details', 'tool.details', projection.details, revision, SLOT_ORDINAL.details, 'Details',
    ));
  }
  blocks.push(...delegationRefsBlocks(projection.identity?.tool, projection.output?.value, revision));
  return blocks;
}
