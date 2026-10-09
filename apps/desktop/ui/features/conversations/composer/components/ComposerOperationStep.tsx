import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { ToolCallRow } from '../../transcript/public.js';
import type { ThreadActivityStatus } from '../../transcript/model/thread-primitives.js';
import type { TurnActivity } from '../../transcript/model/turn-activity.js';
import { toolRowParts } from '../model/tool-row-parts.js';

const STATUS: Record<TurnActivity['status'], { status: ThreadActivityStatus; note?: string }> = {
  // A step still open inside the drawer is waiting on the question above it; the live one is the row below.
  working: { status: 'waiting' },
  succeeded: { status: 'completed' },
  failed: { status: 'failed' },
  cancelled: { status: 'waiting', note: 'Stopped' },
  unknown: { status: 'waiting', note: 'Outcome unavailable' },
};

/** The command as the input a chat row would show, so it expands the same way. */
const inputBlock = (id: string, text: string): HarnessContentBlock => ({
  id: `${id}:input`, blockKey: 'input', ordinal: 0, contentModelVersion: 1, semanticType: 'tool.input',
  relation: null, label: null, mediaType: null, revision: 0, storage: { kind: 'inline_text', text },
  metadata: null, complete: true, contentSha256: null, byteCount: null,
});

/** One step, drawn by the same row a chat session uses for a tool call. */
export function ComposerOperationStep({ item }: { item: TurnActivity }) {
  const { label, chip, input } = toolRowParts(item.label, item.detail);
  const { status, note } = STATUS[item.status];
  return <ToolCallRow label={label} chip={chip} status={status} {...(note ? { note } : {})}
    blocks={[inputBlock(item.id, input)]} />;
}
