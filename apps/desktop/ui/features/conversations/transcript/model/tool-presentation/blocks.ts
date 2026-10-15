import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import {
  FULL_INLINE_LINE_LIMIT,
  INLINE_LINE_BUDGET,
  type PresentedBlock,
  type PresentedLine,
  type PresentedTone,
  type InlinePreview,
} from './contracts.js';
import { extractFailureText, unwrapPayload } from './payload.js';

/** Never hand an unbounded string to the renderer, however it was produced. */
const MAX_PRESENTED_CHARACTERS = 200_000;

/** Human labels for the semantics this build understands. */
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

/** Semantics that carry no information a reader wants. */
const HIDDEN_SEMANTICS = new Set(['tool.exit']);

/** Is this block already visible somewhere else on the item? */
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

/** Project one block into everything the renderer needs. */
export function presentBlock(block: HarnessContentBlock, failed = false, preview?: InlinePreview): PresentedBlock {
  const body = blockBody(block, failed);
  const allLines = body === null ? [] : toLines(preview?.text ?? body, failed);
  const shortEnough = allLines.length <= FULL_INLINE_LINE_LIMIT;
  const budget = shortEnough ? allLines.length : INLINE_LINE_BUDGET;
  return {
    title: blockTitle(block),
    lines: allLines.slice(0, budget),
    totalLines: preview?.totalLines ?? allLines.length,
    truncated: preview?.truncated ?? allLines.length > budget,
    body,
    artifactId: block.storage.kind === 'artifact' ? block.storage.artifactId : null,
    monospace: isMonospace(block, block.semanticType),
    mediaType: block.mediaType,
    byteCount: block.byteCount,
    semanticType: block.semanticType,
  };
}
