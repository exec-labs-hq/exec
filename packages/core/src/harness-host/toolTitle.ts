/**
 * The one definition of "a tool call has a usable name".
 *
 * Vendors report an unnamed MCP tool as an empty string, not as an absent
 * field. `"" ?? fallback` keeps the empty string, so a nullish check let a blank
 * title reach the transcript, where the row had no name and its first argument
 * read as the tool. A title is usable only when it has visible text.
 */

import type { HarnessEvent } from './protocol.js';

/** The neutral noun for a tool call whose vendor gave no usable name. */
export const TOOL_TITLE_FALLBACK = 'Tool call';

/** The trimmed text when it has any, otherwise `undefined`. */
export function nonBlank(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Name a tool call: the vendor's own title, else the tool it invoked, else a
 * neutral noun. The tool name is the vendor's real identifier, so it is honest
 * even when it is not pretty.
 */
export function toolTitle(input: {
  readonly title?: unknown;
  readonly toolName?: unknown;
  readonly fallback?: string;
}): string {
  return nonBlank(input.title)
    ?? nonBlank(input.toolName)
    ?? nonBlank(input.fallback)
    ?? TOOL_TITLE_FALLBACK;
}

/**
 * Make an outgoing event's display name usable, whichever adapter produced it.
 *
 * Adapters differ and vendors change, so this runs once at the host boundary
 * instead of in every pack. A blank `item_upsert` title is omitted, because the
 * item still has its semantic type and readers pick their own fallback. An
 * `activity` label is required, so a blank one becomes the neutral noun.
 */
export function withUsableTitle(event: HarnessEvent): HarnessEvent {
  if (event.kind === 'activity') {
    const label = toolTitle({ title: event.label });
    return label === event.label ? event : { ...event, label };
  }
  if (event.kind === 'item_upsert' && event.title !== undefined) {
    const title = nonBlank(event.title);
    if (title === event.title) return event;
    const copy = { ...event };
    if (title === undefined) delete copy.title;
    else copy.title = title;
    return copy;
  }
  return event;
}
