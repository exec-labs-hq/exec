import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import type {
  HarnessTranscriptRow,
  HarnessTranscriptTurn,
} from './harness-transcript/contracts.js';
import {
  harnessErrorMessage,
  parseHarnessActivity,
} from './harness-transcript/projection.js';
import type { ThreadActivityEntry } from './thread-primitives.js';
import {
  blockTitle,
  extractFailureText,
  isHiddenBlock,
  presentToolSection,
  toolIoSections,
  toolChipText,
  toolFailureNote,
  unwrapPayload,
} from './tool-presentation.js';

function formatPayloadValue(value: unknown, failed: boolean): string {
  if (failed) return extractFailureText(value);
  const text = unwrapPayload(value);
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return text;
    }
  }
  return text;
}

function extractBlockBody(block: HarnessContentBlock, failed: boolean): string | null {
  switch (block.storage.kind) {
    case 'inline_text':
      return block.storage.text;
    case 'inline_json':
      return formatPayloadValue(block.storage.value, failed);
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
      return block.label ? `[Artifact: ${block.label}]` : `[Artifact: ${block.storage.artifactId}]`;
  }
}

function formatActivity(
  activity: ThreadActivityEntry,
  blocks: readonly HarnessContentBlock[],
): string {
  const parts: string[] = [];
  const chip = toolChipText(activity.detail, blocks);
  const detailStr = chip && chip !== activity.label ? ` (${chip})` : '';
  const failed = activity.status === 'failed';

  parts.push(`Tool Call: ${activity.label}${detailStr}`);

  const payloads = toolIoSections(blocks);
  let hasOutputBlock = false;

  for (const section of payloads) {
    const document = presentToolSection(section);
    const bodies = document.parts
      ? document.parts.map((part) => part.body ?? `[Artifact: ${part.artifactId}]`)
      : [document.presented.body ?? `[Artifact: ${document.presented.artifactId}]`];
    if (bodies.some((body) => body.trim().length > 0)) {
      if (section.title === 'Output') hasOutputBlock = true;
      parts.push(`${section.title}:\n${bodies.map((body) => body.trim()).join('\n\n')}`);
    }
  }

  if (failed && !hasOutputBlock) {
    const failure = toolFailureNote(blocks);
    if (failure) {
      parts.push(`Output:\n${failure}`);
    }
  }

  return parts.join('\n');
}

function formatRow(row: HarnessTranscriptRow): string | null {
  if (row.kind === 'item') {
    if (row.item.kind === 'assistant_message') {
      const parts: string[] = [];
      const text = row.item.textContent?.trim();
      if (text) parts.push(text);
      const extraBlocks = row.item.contentBlocks.filter((block) => !isHiddenBlock(block));
      for (const block of extraBlocks) {
        const body = extractBlockBody(block, false);
        if (body?.trim()) {
          parts.push(`${blockTitle(block)}:\n${body.trim()}`);
        }
      }
      return parts.length > 0 ? parts.join('\n\n') : null;
    }

    if (row.item.kind === 'error') {
      const errorMsg = row.item.textContent || harnessErrorMessage(row.item);
      return errorMsg?.trim() ? `Error: ${errorMsg.trim()}` : null;
    }

    const activity = parseHarnessActivity(row.item);
    if (activity) {
      return formatActivity(activity, row.item.contentBlocks);
    }

    return null;
  }

  if (row.kind === 'activity_run') {
    const activityParts: string[] = [];
    for (let index = 0; index < row.activities.length; index++) {
      const activity = row.activities[index];
      if (!activity) continue;
      const source = row.items[index] ?? row.items[0];
      const blocks = source?.contentBlocks ?? [];
      const formatted = formatActivity(activity, blocks);
      if (formatted) activityParts.push(formatted);
    }
    return activityParts.length > 0 ? activityParts.join('\n\n') : null;
  }

  return null;
}

/**
 * Serializes all assistant messages, tool inputs, and tool outputs
 * in a conversation turn for clipboard copying.
 */
export function serializeTurnResponse(turn: HarnessTranscriptTurn): string {
  const sections: string[] = [];
  for (const row of turn.rows) {
    const formatted = formatRow(row);
    if (formatted) {
      sections.push(formatted);
    }
  }
  return sections.join('\n\n');
}
