/**
 * The GPT-Live wire protocol, narrowed to what Exec uses.
 *
 * Why: provider frames are untrusted JSON. Everything past this file sees a small, typed
 * `LiveEvent` or nothing, so a renamed field or a hostile frame cannot reach the session logic.
 * Verified against the live service (gpt-live-1) on 2026-11-06 and 2026-11-08, including the parts
 * the documentation leaves out: output audio is a continuous stream of 100 ms chunks with no
 * timestamps, silence included, `acknowledgement_delay_ms` is capped at 800, `session.tools` is
 * refused, and function calling is `delegation.type: "responses"`: the voice answers at once while
 * a delegate model calls the functions. Appends addressed to a responses delegation are refused;
 * appends with a null `delegation_id` are spoken.
 *
 * Plain English: this file turns raw messages into a few clear events, and builds the few
 * messages we send.
 */

import { DELEGATE_INSTRUCTIONS } from './delegateInstructions.js';

/** PCM16 mono at 24 kHz in both directions, the format exec-audiod already speaks. */
export const LIVE_SAMPLE_RATE = 24_000;
/** Bytes of PCM16 per millisecond at the sample rate above. */
export const LIVE_BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
/** The service refuses a larger value. */
export const MAX_ACKNOWLEDGEMENT_DELAY_MS = 800;
/** The service caps one append at 500 tokens. A character budget well inside that, for any language. */
export const MAX_APPEND_CHARS = 1_200;

export type LiveEvent =
  | { type: 'started'; sessionId: string }
  | { type: 'audio'; pcm: Buffer }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; startMs: number; endMs: number }
  | { type: 'delegation'; id: string; offsetMs: number; target: string }
  /** The delegate model began a function call. Its arguments stream in as `tool_args`. */
  | { type: 'tool_started'; delegationId: string; itemId: string; callId: string; name: string }
  | { type: 'tool_args'; itemId: string; delta: string }
  /** The delegate model finished a function call: run it and answer with `toolOutputFrame`. */
  | { type: 'tool_call'; delegationId: string; itemId: string; callId: string; name: string; arguments: string }
  /** One delegate run is over (`completed`, `failed`, `incomplete`, `cancelled`). */
  | { type: 'delegate_ended'; delegationId: string; status: string }
  | { type: 'appended'; kind: AppendKind; clientEventId: string }
  | { type: 'usage'; seconds: number }
  | { type: 'error'; code: string; message: string; clientEventId: string | null }
  /** `usageSeconds` is the final cumulative voice time, the figure to bill against. */
  | { type: 'closed'; reason: string; usageSeconds: number | null };

export type AppendKind = 'thinking' | 'commentary' | 'instructions';

type Frame = Record<string, unknown>;

const isObject = (value: unknown): value is Frame =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** One server frame as an event, or `null` for anything unknown or malformed. */
export function parseLiveEvent(raw: string): LiveEvent | null {
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(frame)) return null;
  switch (frame.type) {
    case 'session.started': {
      const id = isObject(frame.session) ? text(frame.session.id) : null;
      return id === null ? null : { type: 'started', sessionId: id };
    }
    case 'session.output_audio.delta': {
      const delta = text(frame.delta);
      return delta === null ? null : { type: 'audio', pcm: Buffer.from(delta, 'base64') };
    }
    case 'session.input_transcript.delta':
    case 'session.output_transcript.delta': {
      const delta = text(frame.delta);
      const startMs = finite(frame.start_ms);
      const endMs = finite(frame.end_ms);
      if (delta === null || startMs === null || endMs === null) return null;
      const role = frame.type === 'session.input_transcript.delta' ? 'user' : 'assistant';
      return { type: 'transcript', role, text: delta, startMs, endMs };
    }
    case 'session.delegation.created': {
      const delegation = isObject(frame.delegation) ? frame.delegation : null;
      const id = delegation === null ? null : text(delegation.id);
      const offsetMs = finite(frame.offset_ms);
      if (delegation === null || id === null || offsetMs === null) return null;
      return { type: 'delegation', id, offsetMs, target: text(delegation.target) ?? 'unknown' };
    }
    case 'response.event':
      return parseDelegateEvent(frame);
    case 'session.thinking.appended':
    case 'session.commentary.appended':
    case 'session.instructions.appended': {
      const clientEventId = text(frame.client_event_id);
      if (clientEventId === null) return null;
      const kind = (frame.type as string).split('.')[1] as AppendKind;
      return { type: 'appended', kind, clientEventId };
    }
    case 'session.usage.updated': {
      const seconds = isObject(frame.usage) ? finite(frame.usage.seconds) : null;
      return seconds === null ? null : { type: 'usage', seconds };
    }
    case 'error': {
      const error = isObject(frame.error) ? frame.error : {};
      return {
        type: 'error',
        code: text(error.code) ?? 'unknown',
        message: text(error.message) ?? 'The voice service reported an error.',
        clientEventId: text(error.client_event_id) ?? text(frame.client_event_id),
      };
    }
    case 'session.closed': {
      const seconds = isObject(frame.usage) ? finite(frame.usage.seconds) : null;
      return { type: 'closed', reason: text(frame.reason) ?? 'closed', usageSeconds: seconds };
    }
    default:
      return null;
  }
}

/** A function the delegate model may call. Exec runs it and returns the result. */
export interface LiveToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface LiveStartOptions {
  model: string;
  instructions: string;
  /** `null` leaves the choice to the service. */
  voice: string | null;
  acknowledgementDelayMs: number;
  /**
   * With tools, the voice model hands work to a delegate model that calls these functions
   * (`delegation.type: "responses"`). Without, delegations come back as plain requests (`"client"`).
   * The service picks the delegate model from the relay, never from this process.
   */
  tools?: readonly LiveToolSpec[];
}

/** A `response.event` frame: one event of the delegate model's own response stream. */
function parseDelegateEvent(frame: Frame): LiveEvent | null {
  const delegationId = text(frame.delegation_id);
  const event = isObject(frame.event) ? frame.event : null;
  if (delegationId === null || event === null) return null;
  const item = isObject(event.item) ? event.item : null;
  switch (event.type) {
    case 'response.output_item.added': {
      const itemId = item === null ? null : text(item.id);
      const callId = item === null ? null : text(item.call_id);
      const name = item === null ? null : text(item.name);
      if (item?.type !== 'function_call' || itemId === null || callId === null || name === null) return null;
      return { type: 'tool_started', delegationId, itemId, callId, name };
    }
    case 'response.function_call_arguments.delta': {
      const itemId = text(event.item_id);
      const delta = text(event.delta);
      return itemId === null || delta === null ? null : { type: 'tool_args', itemId, delta };
    }
    case 'response.output_item.done': {
      const itemId = item === null ? null : text(item.id);
      const callId = item === null ? null : text(item.call_id);
      const name = item === null ? null : text(item.name);
      const args = item === null ? null : text(item.arguments);
      if (item?.type !== 'function_call' || itemId === null || callId === null || name === null || args === null) return null;
      return { type: 'tool_call', delegationId, itemId, callId, name, arguments: args };
    }
    case 'response.completed':
    case 'response.failed':
    case 'response.incomplete':
    case 'response.cancelled': {
      const status = (event.type as string).slice('response.'.length);
      return { type: 'delegate_ended', delegationId, status };
    }
    default:
      return null;
  }
}

/** The first frame. Client delegation: Exec runs the work and speaks only what it verifies. */
export function startFrame(options: LiveStartOptions): string {
  const output = options.voice === null ? {} : { output: { voice: options.voice } };
  return JSON.stringify({
    type: 'session.start',
    event_id: 'start',
    session: {
      model: options.model,
      instructions: options.instructions,
      audio: { format: { type: 'audio/pcm', rate: LIVE_SAMPLE_RATE }, ...output },
      delegation: options.tools === undefined
        ? {
          type: 'client',
          acknowledgement_delay_ms: Math.min(
            MAX_ACKNOWLEDGEMENT_DELAY_MS,
            Math.max(0, Math.trunc(options.acknowledgementDelayMs)),
          ),
        }
        : {
          type: 'responses',
          responses: {
            instructions: DELEGATE_INSTRUCTIONS,
            tools: options.tools.map((tool) => ({
              type: 'function',
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            })),
          },
        },
    },
  });
}

/** The answer to a function call. Send every answer of a run, then `responseCreateFrame` once. */
export const toolOutputFrame = (eventId: string, callId: string, output: string): string =>
  JSON.stringify({
    type: 'response.item.create',
    event_id: eventId,
    item: { type: 'function_call_output', call_id: callId, output },
  });

/** Let the delegate model continue after its function calls were answered. */
export const responseCreateFrame = (eventId: string): string =>
  JSON.stringify({ type: 'response.create', event_id: eventId });

export const audioFrame = (pcm: Buffer): string =>
  JSON.stringify({ type: 'session.input_audio.append', audio: pcm.toString('base64') });

export const controlFrame = (type: 'session.input_audio.mute' | 'session.input_audio.unmute' | 'session.close'): string =>
  JSON.stringify({ type });

/** An update about one delegation, or about the whole session when `delegationId` is `null`. */
export const appendFrame = (
  kind: AppendKind,
  eventId: string,
  delegationId: string | null,
  content: string,
): string =>
  JSON.stringify({
    type: `session.${kind}.append`,
    event_id: eventId,
    delegation_id: delegationId,
    content,
  });

/**
 * Split text into appends the service accepts, breaking at a sentence or a space where it can.
 * Nothing is dropped: every character of the input ends up in exactly one chunk.
 */
export function chunkForAppend(content: string, maxChars: number = MAX_APPEND_CHARS): string[] {
  const chunks: string[] = [];
  let rest = content.trim();
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('\n'));
    const space = window.lastIndexOf(' ');
    let cut = sentence > maxChars / 2 ? sentence + 1 : space > maxChars / 2 ? space : maxChars;
    // Never split a surrogate pair: half an emoji is not text.
    const last = rest.charCodeAt(cut - 1);
    if (cut === maxChars && last >= 0xd800 && last <= 0xdbff) cut -= 1;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}
