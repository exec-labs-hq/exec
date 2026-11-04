import type { HarnessLedgerItem } from '../../../entities/harness/model/ledger.js';

const REFS_TYPE = 'personal.delegation.refs';
const MAX_IDS = 64;
const MAX_TEXT_PARTS = 8;
const DELEGATE = /(?:^|[^a-z0-9])orchestration_delegate$/iu;
const MAX_PARSE_CHARS = 1024 * 1024;
const WORKER_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/u;
/** Mirrors the native receipt states, minus `refused`. */
const ACCEPTED = new Set(['starting', 'queued', 'blocked']);

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function receiptsOf(value: unknown): unknown[] | null {
  return isRecord(value) && Array.isArray(value.receipts) ? value.receipts : null;
}

function fromText(content: unknown): { receipts: unknown[]; isError: boolean } | null {
  const parts = typeof content === 'string' ? [content] : Array.isArray(content)
    ? content.slice(0, MAX_TEXT_PARTS).map((c) => (isRecord(c) && c.type === 'text' && typeof c.text === 'string' ? c.text : '')) : [];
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

/** Known wrappers only: the Pi `details.execMcp` shape, MCP structuredContent, and text JSON. */
function findReceipts(output: unknown): { receipts: unknown[]; isError: boolean } | null {
  if (typeof output === 'string' || Array.isArray(output)) return fromText(output);
  if (!isRecord(output)) return null;
  const exec = isRecord(output.details) && isRecord(output.details.execMcp) ? output.details.execMcp : null;
  const isError = output.isError === true || exec?.isError === true;
  const direct = receiptsOf(exec?.structuredContent) ?? receiptsOf(output.structuredContent);
  if (direct) return { receipts: direct, isError };
  const text = fromText(output.content);
  return text && { receipts: text.receipts, isError: text.isError || isError };
}

function validIds(candidates: unknown[]): string[] {
  const ids: string[] = [];
  for (const id of candidates.slice(0, MAX_IDS)) {
    if (typeof id === 'string' && WORKER_ID.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function parsed(json: string | null): Json | null {
  try {
    const value: unknown = JSON.parse(json ?? '{}');
    return isRecord(value) ? value : null;
  } catch { return null; }
}

/** The call must itself be orchestration_delegate: by its activity label or its tool identity block. */
function isDelegateCall(item: HarnessLedgerItem, payload: Json): boolean {
  if (typeof payload.label === 'string' && DELEGATE.test(payload.label.trim())) return true;
  const identity = item.contentBlocks.find((b) => b.semanticType === 'tool.identity');
  const value = identity?.storage.kind === 'inline_json' ? identity.storage.value : null;
  return isRecord(value) && typeof value.tool === 'string' && DELEGATE.test(value.tool.trim());
}

/**
 * Worker ids a delegate result claims. They are claims only: the caller must
 * corroborate each against the owned Run before anything is shown. Only a
 * completed orchestration_delegate call can claim, and at most 64 receipts are
 * ever examined.
 */
export function claimedWorkerIds(item: HarnessLedgerItem): string[] {
  if (item.kind !== 'activity') return [];
  const payload = parsed(item.payloadJson);
  if (!payload || !isDelegateCall(item, payload) || payload.status === 'failed' || payload.status === 'cancelled') return [];
  const refs = item.contentBlocks.find((b) => b.semanticType === REFS_TYPE && b.storage.kind === 'inline_json');
  if (refs && refs.storage.kind === 'inline_json') {
    const value = refs.storage.value;
    if (isRecord(value) && Array.isArray(value.workerIds)) return validIds(value.workerIds);
  }
  const output = item.contentBlocks.find((b) => b.semanticType === 'tool.output');
  const stored = output?.storage;
  const value = stored?.kind === 'inline_json' ? stored.value : stored?.kind === 'inline_text' ? stored.text : null;
  const found = value === null ? null : findReceipts(value);
  if (!found || found.isError) return [];
  return validIds(found.receipts.slice(0, MAX_IDS).flatMap((r) => (isRecord(r) && typeof r.state === 'string'
    && ACCEPTED.has(r.state) ? [r.workerId] : [])));
}
