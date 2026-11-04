/**
 * Bounded worker references from `orchestration_delegate` results.
 *
 * Tool output spills to artifact storage above the inline JSON/text limits, and
 * a delegate call can admit many items. This keeps only stable worker ids in a
 * small dedicated block so presentation can still find them. The ids are claims:
 * a reader must corroborate them against the owned Run. Raw inputs, outputs and
 * reasoning never enter this block.
 */
import { inlineJsonBlock, type PreparedContentBlock } from './transcriptV2.js';

export const DELEGATION_REFS_SEMANTIC_TYPE = 'personal.delegation.refs';
export const DELEGATION_REFS_BLOCK_KEY = 'delegation.refs';
/** Fixed so started and completed revisions never move this block. */
export const DELEGATION_REFS_ORDINAL = 20;
export const MAX_DELEGATION_WORKER_IDS = 64;

const MAX_PARSE_CHARS = 1024 * 1024;
const WORKER_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/u;
/** Canonical ReceiptState minus `refused`; anything else fails closed. */
const ACCEPTED_STATES = new Set(['starting', 'queued', 'blocked']);

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export function isDelegateToolName(name: unknown): boolean {
  return typeof name === 'string' && /(?:^|[^a-z0-9])orchestration_delegate$/iu.test(name.trim());
}

type Found = { receipts: unknown[]; isError: boolean };

function receiptsOf(structured: unknown): unknown[] | null {
  return isRecord(structured) && Array.isArray(structured.receipts) ? structured.receipts : null;
}

function receiptsFromText(content: unknown): Found | null {
  const parts = typeof content === 'string' ? [content] : Array.isArray(content)
    ? content.map((c) => (isRecord(c) && c.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    : [];
  for (const text of parts) {
    if (!text || text.length > MAX_PARSE_CHARS) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      const receipts = receiptsOf(parsed);
      if (receipts) return { receipts, isError: isRecord(parsed) && parsed.isError === true };
    } catch { /* not JSON */ }
  }
  return null;
}

/** Locate receipts in the Pi wrapper, a Codex MCP result, or text content. */
function findIn(root: unknown, outerError: boolean): Found | null {
  if (typeof root === 'string' || Array.isArray(root)) {
    const found = receiptsFromText(root);
    return found && { ...found, isError: found.isError || outerError };
  }
  if (!isRecord(root)) return null;
  const exec = isRecord(root.details) && isRecord(root.details.execMcp) ? root.details.execMcp : null;
  const isError = outerError || root.isError === true || exec?.isError === true;
  const direct = receiptsOf(exec?.structuredContent) ?? receiptsOf(root.structuredContent)
    ?? receiptsOf(root.structured_content);
  if (direct) return { receipts: direct, isError };
  const text = receiptsFromText(root.content);
  return text && { ...text, isError: text.isError || isError };
}

function findReceipts(output: unknown): Found | null {
  const outerError = isRecord(output) && (output.isError === true || output.is_error === true);
  const found = findIn(output, outerError);
  if (found) return found;
  return isRecord(output) && 'result' in output ? findIn(output.result, outerError) : null;
}

/** Valid, unique, successful worker ids, capped. */
export function delegationWorkerIds(output: unknown): string[] {
  const found = findReceipts(output);
  if (!found || found.isError) return [];
  const ids: string[] = [];
  // Scan only what the native admit can return, never an unbounded invalid prefix.
  for (const receipt of found.receipts.slice(0, MAX_DELEGATION_WORKER_IDS)) {
    if (!isRecord(receipt) || typeof receipt.workerId !== 'string') continue;
    if (typeof receipt.state !== 'string' || !ACCEPTED_STATES.has(receipt.state)) continue;
    if (!WORKER_ID.test(receipt.workerId)) continue;
    if (ids.includes(receipt.workerId)) continue;
    ids.push(receipt.workerId);
  }
  return ids;
}

/** The refs block, or an empty list for other tools and unusable output. */
export function delegationRefsBlocks(
  toolName: unknown,
  output: unknown,
  revision: number,
): PreparedContentBlock[] {
  if (!isDelegateToolName(toolName)) return [];
  const workerIds = delegationWorkerIds(output);
  if (workerIds.length === 0) return [];
  return [{
    block: inlineJsonBlock(
      DELEGATION_REFS_BLOCK_KEY, DELEGATION_REFS_SEMANTIC_TYPE, { workerIds },
      revision, DELEGATION_REFS_ORDINAL, 'Delegated work',
    ),
  }];
}
