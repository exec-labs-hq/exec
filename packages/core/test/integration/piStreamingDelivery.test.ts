/**
 * Live Pi text reaches the wire, through every real layer, on a pipe that stalls.
 *
 * Nothing is faked below the adapter except the vendor process and the socket:
 * the Pi pack, the Harness Host, the outbound arbiter, and the frame encoder are
 * the production ones, and the Pi frames are a real `pi --mode rpc` recording.
 *
 * Two properties are proven together, because fixing one by breaking the other
 * would be worse than the original defect:
 *
 * 1. No visible text is lost when the pipe is busy. Assistant deltas are the
 *    lowest-priority traffic on a single pipe, so they are refused constantly
 *    under load and used to be discarded on refusal.
 * 2. Frame sequence numbers stay dense and assigned at write admission. The
 *    native bridge fails the whole Host epoch on a sequence gap, so a lane that
 *    numbered frames when they were produced would turn a lost character into a
 *    killed session.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../../src/harness-host/adapter.js';
import { encodeFrame } from '../../src/harness-host/codec.js';
import { HarnessHost, type HostTransport } from '../../src/harness-host/host.js';
import {
  HarnessOutboundArbiter,
  type WritableProtocolStream,
} from '../../src/harness-host/outboundArbiter.js';
import { PiAdapter } from '../../src/harness-host/packs/pi/index.js';
import type { HarnessHostToHost } from '../../src/harness-host/protocol.js';
import type { JsonRpcChannel } from '../../src/harness-host/transport/jsonRpc.js';

const SESSION_ID = 'pi-streaming-delivery';
const EXEC_TURN_ID = 'exec-turn-1';

const RECORDING = readFileSync(
  join(import.meta.dirname, '..', 'golden/pi/tool-stream.ndjson'),
  'utf8',
)
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Record<string, unknown>);

/** The assistant text Pi committed, per message, derived from the recording. */
const COMMITTED = RECORDING.flatMap((frame) => {
  if (frame.type !== 'message_end') return [];
  const message = frame.message as { role?: string; content?: unknown };
  if (message.role !== 'assistant' || !Array.isArray(message.content)) return [];
  return [message.content
    .filter((part): part is { type: 'text'; text: string } =>
      typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text')
    .map((part) => part.text)
    .join('')];
});

/**
 * A congested but living socket.
 *
 * Every write reports the buffer as full and drains a tick later, which is what
 * a real pipe does under sustained load. The point is that a writer is in
 * flight whenever the adapter offers a frame, so transient admission - the
 * lowest priority on this pipe - is refused over and over.
 */
class CongestedStream extends EventEmitter implements WritableProtocolStream {
  readonly lines: string[] = [];
  writable = true;

  write(line: string): boolean {
    this.lines.push(line);
    setImmediate(() => this.emit('drain'));
    return false;
  }
}

class RecordedPiChannel implements JsonRpcChannel {
  private lineHandler: ((line: string) => void | Promise<void>) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;

  constructor(private readonly state: Record<string, unknown>) {}

  write(line: string): void {
    const request = JSON.parse(line) as Record<string, unknown>;
    if (request.id === undefined || typeof request.type !== 'string') return;
    void this.lineHandler?.(JSON.stringify({
      type: 'response',
      id: request.id,
      command: request.type,
      success: true,
      data: request.type === 'get_state' ? this.state : {},
    }));
  }

  onLine(handler: (line: string) => void | Promise<void>): void {
    this.lineHandler = handler;
  }

  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
  }

  log(): void {}

  async replay(frame: Record<string, unknown>): Promise<void> {
    await this.lineHandler?.(JSON.stringify(frame));
  }

  close(): void {
    this.exitHandler?.('recording finished');
  }
}

function request(id: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ t: 'request', id, payload });
}

test('a stalling pipe delays Pi text without losing a character of it', async () => {
  const stream = new CongestedStream();
  const arbiter = new HarnessOutboundArbiter(stream);
  const transport: HostTransport = {
    send(frame: HarnessHostToHost, priority = 'ordinary') {
      return arbiter.sendControl(encodeFrame(frame), priority);
    },
    async sendEvent(deliveryClass, sessionId, coalescedKey, createLine) {
      switch (deliveryClass) {
        case 'durable':
          if (sessionId === null) throw new Error('durable event requires a session');
          await arbiter.sendDurable(sessionId, createLine);
          return true;
        case 'coalesced':
          if (coalescedKey === null) throw new Error('coalesced event requires a key');
          arbiter.setCoalesced(sessionId, coalescedKey, createLine);
          return true;
        case 'transient':
          return arbiter.trySendTransient(sessionId, createLine);
      }
    },
    trySendTransient: (sessionId, createLine) => arbiter.trySendTransient(sessionId, createLine),
    whenIdle: () => arbiter.whenIdle(),
    forgetSession: (sessionId) => arbiter.forgetSession(sessionId),
    log() {},
  };

  let channel!: RecordedPiChannel;
  let flowSink: FlowControlledAdapterEventSink = {
    emitDurable: () => Promise.reject(new Error('host is not ready')),
    emitCoalesced: () => undefined,
    tryEmitTransient: () => false,
  };
  const state = (RECORDING.find(
    (frame) => frame.type === 'response' && frame.command === 'get_state',
  )?.data ?? {}) as Record<string, unknown>;
  const adapter = new PiAdapter({
    emit: () => undefined,
    emitV2: {
      emitDurable: (sessionId, event: AdapterEvent) => flowSink.emitDurable(sessionId, event),
      emitCoalesced: (sessionId, event: AdapterEvent) => flowSink.emitCoalesced(sessionId, event),
      tryEmitTransient: (sessionId, event: AdapterEvent) =>
        flowSink.tryEmitTransient(sessionId, event),
      whenIdle: () => flowSink.whenIdle?.() ?? Promise.resolve(),
    },
    channelFactory: () => {
      channel = new RecordedPiChannel(state);
      return channel;
    },
    detectFn: async () => ({
      installed: true,
      version: '0.84.4',
      configPath: '/home/example/.pi/agent/settings.json',
      configPresent: true,
    }),
  });
  const host = new HarnessHost({
    hostVersion: 'harness-host/integration',
    adapters: [adapter],
    transport,
    now: () => 1_788_594_000_000,
  });
  flowSink = host.flowControlledEventSink();

  await host.handleLine(request('create', {
    op: 'session.create',
    sessionId: SESSION_ID,
    threadId: 'thread-1',
    harnessId: 'pi',
    worktreePath: '/tmp/exec-pi-integration/worktree',
    transcriptProtocol: 'v2',
  }));
  await host.handleLine(request('send', {
    op: 'session.send',
    sessionId: SESSION_ID,
    execTurnId: EXEC_TURN_ID,
    text: 'recorded prompt',
  }));

  // Replay the recording against the congested writer. Nothing here waits for
  // the pipe: the vendor keeps producing exactly as it would in production.
  for (const frame of RECORDING.filter((entry) => entry.type !== 'response')) {
    await channel.replay(frame);
  }
  await arbiter.whenIdle();
  // Coalesced state can requeue itself once more behind the last event.
  for (let tick = 0; tick < 32; tick += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await arbiter.whenIdle();

  const frames = stream.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const envelopes = frames
    .filter((frame) => frame.t === 'event')
    .map((frame) => frame.envelope as {
      sessionId: string | null;
      sequence: number;
      event: { kind: string; itemId?: string; text?: string; semanticType?: string };
    });

  const live = new Map<string, string>();
  for (const envelope of envelopes) {
    if (envelope.event.kind !== 'message_delta') continue;
    const itemId = envelope.event.itemId!;
    live.set(itemId, `${live.get(itemId) ?? ''}${envelope.event.text ?? ''}`);
  }

  assert.deepEqual(
    [...live.values()],
    COMMITTED,
    'every character Pi streamed reached the wire, in order, despite the stall',
  );

  // Live text must be complete before the record that replaces it is written.
  // Durable frames outrank transient ones in the arbiter, so without ordering
  // the stored message overtakes the tail and the rest of the text lands after
  // its own completion - the UI then shows the message twice, once whole and
  // once as an orphaned fragment.
  const seenText = new Map<string, string>();
  for (const envelope of envelopes) {
    if (envelope.event.kind === 'message_delta') {
      const itemId = envelope.event.itemId!;
      seenText.set(itemId, `${seenText.get(itemId) ?? ''}${envelope.event.text ?? ''}`);
      continue;
    }
    if (envelope.event.kind !== 'item_upsert') continue;
    if (envelope.event.semanticType !== 'assistant.message') continue;
    const stored = envelope.event as unknown as {
      nativeItemId?: string;
      blocks?: Array<{ storage?: { kind: string; text?: string } }>;
    };
    const text = stored.blocks?.[0]?.storage?.text ?? '';
    assert.equal(
      seenText.get(stored.nativeItemId ?? ''),
      text,
      'the whole message was already on the wire before its stored record was',
    );
  }

  // The native bridge treats a gap as a fatal epoch fault, so this is not a
  // stylistic assertion: sequences must stay dense per scope no matter how many
  // frames were refused on the way.
  const sessionSequences = envelopes
    .filter((envelope) => envelope.sessionId === SESSION_ID)
    .map((envelope) => envelope.sequence);
  assert.deepEqual(
    sessionSequences,
    sessionSequences.map((_value, index) => index + 1),
    'sequence numbers are assigned at write admission, densely and in order',
  );
});
