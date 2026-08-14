/**
 * Turn raw harness content blocks into something a person can read at a glance.
 *
 * Vendors hand us their payloads verbatim, so a tool result routinely arrives as
 * JSON wrapped in JSON wrapped in a transport envelope. Printing that verbatim is
 * what made the transcript unreadable. This module is the single place that
 * decides how a payload becomes a short, honest summary, and it is deliberately
 * free of React so the rules can be reasoned about and tested on their own.
 *
 * It never invents information. When a payload cannot be understood it is passed
 * through unchanged rather than guessed at.
 */
import type { HarnessContentBlock } from '../../shared/ipc.js';

/** How many lines a collapsed row shows before it offers the full payload. */
export const INLINE_LINE_BUDGET = 3;

/**
 * Payloads at or under this many lines render completely inline.
 *
 * Anything shorter than a paragraph is cheaper to read in place than to open in
 * a tab, so a short error never costs the user a second click.
 */
export const FULL_INLINE_LINE_LIMIT = 8;

/** Guard against a maliciously or accidentally self-nesting payload. */
const MAX_UNWRAP_DEPTH = 6;

/** Never hand an unbounded string to the renderer, however it was produced. */
const MAX_PRESENTED_CHARACTERS = 200_000;

export type PresentedTone = 'plain' | 'add' | 'remove' | 'danger';

export interface PresentedLine {
  readonly text: string;
  readonly tone: PresentedTone;
}

export interface PresentedBlock {
  /** Human label. Never a semantic type, never a vendor identifier. */
  readonly title: string;
  /** The lines to show inline, already budgeted. */
  readonly lines: readonly PresentedLine[];
  /** Total lines available, so the row can say what opening would reveal. */
  readonly totalLines: number;
  /** True when `lines` is a prefix rather than the whole payload. */
  readonly truncated: boolean;
  /** Full text for the center-pane tab. Null when the body lives in an artifact. */
  readonly body: string | null;
  /** Set when the payload is stored as an artifact and must be streamed. */
  readonly artifactId: string | null;
  /** Monospace is right for code and data, wrong for prose. */
  readonly monospace: boolean;
  readonly mediaType: string | null;
  readonly byteCount: number | null;
  /** The raw semantic type, for support tooling and `title` attributes only. */
  readonly semanticType: string;
}

/**
 * Human labels for the semantics this build understands.
 *
 * A semantic type is an internal identifier. Showing one to a user is a product
 * bug, so this map is the only sanctioned path from one to the other.
 */
const SEMANTIC_LABELS: Readonly<Record<string, string>> = {
  'assistant.text': 'Response',
  'file.change': 'Change',
  'file.changes': 'Changes',
  'image.path': 'Image',
  'plan.text': 'Plan',
  'source.reference': 'Source',
  'tool.exit': 'Exit code',
  'tool.identity': 'Tool',
  'tool.input': 'Input',
  'tool.output': 'Output',
  'web.search.query': 'Search',
};

/** Semantics whose body the primary renderer already shows in full. */
const PRIMARY_TEXT_SEMANTICS = new Set(['assistant.text', 'user.text']);

/**
 * Semantics that carry no information a reader wants.
 *
 * An exit code repeats what the status dot already says: a successful call
 * shows "Exit code 0" on every single row, which is pure noise. Failures are
 * reported through the failed status and the error payload, so nothing is lost
 * by never rendering this block.
 */
const HIDDEN_SEMANTICS = new Set(['tool.exit']);

/**
 * Is this block already visible somewhere else on the item?
 *
 * An assistant message renders `textContent` directly, and the same string also
 * arrives as an `assistant.text` block. Rendering both is what printed every
 * reply twice.
 */
export function isPrimaryTextBlock(block: HarnessContentBlock): boolean {
  return PRIMARY_TEXT_SEMANTICS.has(block.semanticType);
}

/** Should this block be kept out of the transcript entirely? */
export function isHiddenBlock(block: HarnessContentBlock): boolean {
  return isPrimaryTextBlock(block) || HIDDEN_SEMANTICS.has(block.semanticType);
}

/** The user-facing name for a block, preferring what the vendor labelled it. */
export function blockTitle(block: HarnessContentBlock): string {
  const provided = block.label?.trim();
  if (provided) return provided;
  const mapped = SEMANTIC_LABELS[block.semanticType];
  if (mapped) return mapped;
  // An unknown semantic type must still not leak. Fall back to a neutral noun.
  return 'Details';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse only when the result is structured.
 *
 * `JSON.parse('"a"')` and `JSON.parse('12')` succeed but tell us nothing, and
 * treating them as structure would strip meaning from ordinary text.
 */
function parseStructured(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/** Pull the text out of a vendor content envelope, if that is what this is. */
function envelopeText(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => (isRecord(entry) && typeof entry.text === 'string' ? entry.text : undefined))
      .filter((entry): entry is string => entry !== undefined);
    return parts.length > 0 ? parts.join('\n') : undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const key of ['content', 'output', 'result', 'stdout', 'text']) {
    const nested = value[key];
    if (typeof nested === 'string') return nested;
    if (Array.isArray(nested)) {
      const joined = envelopeText(nested);
      if (joined !== undefined) return joined;
    }
  }
  return undefined;
}

/**
 * Reduce a payload to the most human form available.
 *
 * Vendors nest aggressively: a tool result can be a JSON string inside a `text`
 * field inside a `content` array inside the block value. Each pass peels one
 * layer, and the loop stops as soon as a layer stops being an envelope.
 */
export function unwrapPayload(value: unknown): string {
  const core = peel(value);
  return typeof core === 'string' ? core : stringify(core);
}

/**
 * Strip transport layers until something meaningful is left.
 *
 * This returns the innermost *value*, not a string, because callers that need to
 * inspect structure must not have to re-parse what was just parsed. Extracting a
 * failure before peeling was returning `{"error":"..."}` verbatim instead of the
 * sentence inside it.
 */
function peel(value: unknown, depth = 0): unknown {
  if (depth >= MAX_UNWRAP_DEPTH) return value;
  if (typeof value === 'string') {
    const structured = parseStructured(value);
    return structured === undefined ? value : peel(structured, depth + 1);
  }
  const inner = envelopeText(value);
  if (inner !== undefined) return peel(inner, depth + 1);
  return value;
}

/** Small objects read better on one line than spread over four. */
const COMPACT_JSON_LIMIT = 72;

function stringify(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    const compact = JSON.stringify(value);
    if (compact !== undefined && compact.length <= COMPACT_JSON_LIMIT) return compact;
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    // Cyclic or otherwise unserialisable. Say so rather than throwing mid-render.
    return 'This content could not be displayed.';
  }
}

/**
 * Find the message a failed tool is trying to report.
 *
 * Packs put the failure in the output payload rather than a dedicated field, so
 * the useful sentence is usually buried under an envelope key.
 */
export function extractFailureText(value: unknown): string {
  const core = peel(value);
  const named = failureFromKeys(core, 0);
  if (named) return named;
  return (typeof core === 'string' ? core : stringify(core)).trim();
}

function failureFromKeys(value: unknown, depth: number): string | null {
  if (depth >= MAX_UNWRAP_DEPTH || !isRecord(value)) return null;
  for (const key of ['error', 'stderr', 'message', 'detail']) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    const nested = failureFromKeys(peel(candidate), depth + 1);
    if (nested) return nested;
  }
  return null;
}

function toneForLine(line: string, failed: boolean): PresentedTone {
  if (failed) return 'danger';
  // Unified-diff markers only. `++` and `---` are headers, not content.
  if (/^\+(?!\+)/.test(line)) return 'add';
  if (/^-(?!-)/.test(line)) return 'remove';
  return 'plain';
}

/** Split into display lines, dropping trailing blank noise but keeping structure. */
function toLines(text: string, failed: boolean): PresentedLine[] {
  const bounded = text.length > MAX_PRESENTED_CHARACTERS
    ? text.slice(0, MAX_PRESENTED_CHARACTERS)
    : text;
  return bounded
    .replace(/\s+$/u, '')
    .split('\n')
    .map((line) => ({ text: line, tone: toneForLine(line, failed) }));
}

function isMonospace(block: HarnessContentBlock, semanticType: string): boolean {
  if (block.mediaType === 'application/json') return true;
  if (block.mediaType?.startsWith('text/') && block.mediaType !== 'text/plain') return true;
  return semanticType !== 'assistant.text' && semanticType !== 'plan.text';
}

/** Read the displayable body out of a block's storage, or null if it is remote. */
function blockBody(block: HarnessContentBlock, failed: boolean): string | null {
  switch (block.storage.kind) {
    case 'inline_text':
      return block.storage.text;
    case 'inline_json':
      return failed
        ? extractFailureText(block.storage.value)
        : unwrapPayload(block.storage.value);
    case 'reference': {
      const target = block.storage.target;
      if (target.kind === 'file') return target.path;
      if (target.kind === 'url') return target.url;
      if (target.kind === 'source') {
        return `${target.path}:${target.line}${target.column === null ? '' : `:${target.column}`}`;
      }
      return 'This reference is unavailable.';
    }
    case 'artifact':
      // Artifacts are streamed by the viewer, never inlined into the transcript.
      return null;
  }
}

/**
 * Project one block into everything the renderer needs.
 *
 * `failed` changes only the extraction strategy and the tone, never the amount
 * of information: a failure is not a reason to hide the payload.
 */
export function presentBlock(block: HarnessContentBlock, failed = false): PresentedBlock {
  const body = blockBody(block, failed);
  const allLines = body === null ? [] : toLines(body, failed);
  const shortEnough = allLines.length <= FULL_INLINE_LINE_LIMIT;
  const budget = shortEnough ? allLines.length : INLINE_LINE_BUDGET;
  return {
    title: blockTitle(block),
    lines: allLines.slice(0, budget),
    totalLines: allLines.length,
    truncated: allLines.length > budget,
    body,
    artifactId: block.storage.kind === 'artifact' ? block.storage.artifactId : null,
    monospace: isMonospace(block, block.semanticType),
    mediaType: block.mediaType,
    byteCount: block.byteCount,
    semanticType: block.semanticType,
  };
}

/**
 * Decode one artifact range into text.
 *
 * `atob` is a global in both the browser and Node, so this stays usable from a
 * test without a DOM. Decoding is non-fatal because a range boundary can split a
 * multi-byte character, and a replacement glyph is better than a thrown render.
 */
export function decodeBase64Text(value: string): string {
  const binary = globalThis.atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** Bytes as something a person reads, not a number they decode. */
export function formatByteCount(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The one-line summary shown on a collapsed row.
 *
 * A path or command identifies a call far better than its tool name, so the chip
 * prefers the vendor's own detail and falls back to the first input value.
 */
export function toolChipText(
  detail: string | undefined,
  blocks: readonly HarnessContentBlock[],
): string | null {
  const provided = detail?.trim();
  if (provided) return provided;
  const input = blocks.find((block) => block.semanticType === 'tool.input');
  if (!input || input.storage.kind !== 'inline_json') return null;
  const value = input.storage.value;
  if (!isRecord(value)) return null;
  // Vendors name the primary argument differently, so try the common ones in
  // rough order of how identifying they are.
  for (const key of ['path', 'file_path', 'filePath', 'command', 'pattern', 'query', 'url']) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}
