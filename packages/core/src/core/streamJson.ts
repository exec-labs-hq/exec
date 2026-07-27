/**
 * Offline stream-json parser — the `Translator` for recorded Claude Code
 * stream-json files, a benchmark/replay tool independent of any live brain.
 * `exec replay` and `exec demo` feed the resulting canonical events through the
 * same EventBus subscribers the live kernel uses (see core/replayRunner).
 */

import { readFileSync } from 'node:fs';
import {
  type CanonicalEvent,
  type EventType,
  type Phase,
  makeEvent,
  SeqCounter,
  assistantText,
  errorPayload,
  newSessionId,
  reasoning,
  toolCall,
  toolResult,
} from './events.js';

// Pure and unit-testable; used to replay recorded Claude Code traces for the
// NarrateBench benchmark. Not a live brain.

export class Translator {
  private seq = new SeqCounter();
  private turnId = 0;
  constructor(private sessionId: string) {}

  private ev(type: EventType, payload: Record<string, unknown>, phase: Phase): CanonicalEvent {
    return makeEvent({
      type,
      payload,
      sessionId: this.sessionId,
      turnId: this.turnId,
      seq: this.seq.next(),
      brain: 'replay',
      phase,
    });
  }

  translate(native: Record<string, any>): CanonicalEvent[] {
    const ntype = native.type;
    const out: CanonicalEvent[] = [];

    if (ntype === 'system' && native.subtype === 'init') {
      this.turnId += 1;
      out.push(this.ev('turn_start', {}, 'confirmed'));
    } else if (ntype === 'assistant') {
      for (const block of native.message?.content ?? []) {
        if (block.type === 'text') {
          out.push(this.ev('assistant_text', assistantText(block.text ?? ''), 'confirmed'));
        } else if (block.type === 'thinking') {
          out.push(this.ev('reasoning', reasoning(block.thinking ?? ''), 'intent'));
        } else if (block.type === 'tool_use') {
          out.push(
            this.ev(
              'tool_call',
              toolCall(block.name ?? '', block.input ?? {}, block.id ?? ''),
              'intent',
            ),
          );
        }
      }
    } else if (ntype === 'user') {
      for (const block of native.message?.content ?? []) {
        if (block.type === 'tool_result') {
          const isErr = Boolean(block.is_error);
          out.push(
            this.ev(
              'tool_result',
              toolResult(block.tool_use_id ?? '', !isErr, summarize(block.content), block.content),
              'confirmed',
            ),
          );
        }
      }
    } else if (ntype === 'result') {
      if (native.is_error) {
        out.push(
          this.ev('error', errorPayload(native.result ?? 'unknown error', false), 'confirmed'),
        );
      }
      out.push(this.ev('turn_end', {}, 'confirmed'));
    }

    return out;
  }
}

/** Best-effort one-line summary of a tool result for narration refs. */
export function summarize(content: unknown): string {
  if (typeof content === 'string') {
    const t = content.trim();
    return t ? t.split('\n')[0].slice(0, 200) : '';
  }
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block && typeof block === 'object' && (block as any).type === 'text') {
        const t = String((block as any).text ?? '').trim();
        if (t) return t.split('\n')[0].slice(0, 200);
      }
    }
  }
  return '';
}

/** Convenience for tests / offline replay. */
export function translateStream(lines: string[], sessionId?: string): CanonicalEvent[] {
  const tr = new Translator(sessionId ?? newSessionId());
  const out: CanonicalEvent[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    out.push(...tr.translate(JSON.parse(line)));
  }
  return out;
}

/** Canonical events from a recorded Claude Code stream-json file. */
export function loadStreamJsonEvents(path: string, sessionId?: string): CanonicalEvent[] {
  const tr = new Translator(sessionId ?? newSessionId());
  const events: CanonicalEvent[] = [];
  for (const raw of readFileSync(path, 'utf-8').split('\n')) {
    const line = raw.trim();
    if (line) events.push(...tr.translate(JSON.parse(line)));
  }
  return events;
}
