/** A replay peer for the Pi pack: documented JSONL exchanges, not a hand-written API. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type {
  AdapterEvent,
  FlowControlledAdapterEventSink,
} from '../../src/harness-host/adapter.js';
import { PiAdapter } from '../../src/harness-host/packs/pi/index.js';
import type { HarnessEvent } from '../../src/harness-host/protocol.js';
import type { HarnessRuntimeEventDraft } from '../../src/harness-host/runtimeEvent.js';
import type { PiDetection } from '../../src/harness-host/packs/pi/settings.js';
import type { JsonRpcChannel } from '../../src/harness-host/transport/jsonRpc.js';

const HANDSHAKE = readFileSync(
  join(import.meta.dirname, '..', 'golden/pi/handshake.ndjson'),
  'utf8',
)
  .trim()
  .split('\n');
export class ReplayChannel implements JsonRpcChannel {
  readonly sent: Array<Record<string, unknown>> = [];
  readonly logs: string[] = [];
  private lineHandler: ((line: string) => void) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;
  private commandReplies = new Map<string, Record<string, unknown>>();
  private nextCommands: Array<Record<string, unknown>> | null = null;

  constructor() {
    for (const line of HANDSHAKE) {
      const frame = JSON.parse(line) as Record<string, unknown>;
      this.commandReplies.set(String(frame.command), frame.data as Record<string, unknown>);
    }
  }

  write(line: string): void {
    const request = JSON.parse(line) as Record<string, unknown>;
    this.sent.push(request);
    const type = request.type;
    if (typeof type !== 'string' || request.id === undefined) return;
    if (
      type === 'switch_session' ||
      type === 'set_model' ||
      type === 'abort' ||
      type === 'prompt'
    ) {
      this.respond(request, {});
      return;
    }
    if (type === 'get_commands' && this.nextCommands) {
      this.respond(request, { commands: this.nextCommands });
      this.nextCommands = null;
      return;
    }
    this.respond(request, this.commandReplies.get(type) ?? {});
  }
  onLine(handler: (line: string) => void): void {
    this.lineHandler = handler;
  }
  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
  }
  log(message: string): void {
    this.logs.push(message);
  }
  async replay(line: string): Promise<void> {
    await this.lineHandler?.(line);
  }
  exit(reason = 'the agent process exited'): void {
    this.exitHandler?.(reason);
  }
  commandsOnNextRead(commands: Array<Record<string, unknown>>): void {
    this.nextCommands = commands;
  }
  stateOnNextRead(state: Record<string, unknown>): void {
    this.commandReplies.set('get_state', state);
  }
  requestsFor(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((request) => request.type === type);
  }

  private respond(request: Record<string, unknown>, data: Record<string, unknown>): void {
    this.lineHandler?.(
      JSON.stringify({
        type: 'response',
        id: request.id,
        command: request.type,
        success: true,
        data,
      }),
    );
  }
}

export interface Recorded {
  sessionId: string | null;
  eventId: string;
  runtime?: HarnessRuntimeEventDraft;
  event: HarnessEvent;
}

export function setup(detection?: Partial<PiDetection>, emitV2?: FlowControlledAdapterEventSink) {
  const events: Recorded[] = [];
  let channel!: ReplayChannel;
  const adapter = new PiAdapter({
    emit: (sessionId, payload) => events.push({ sessionId, ...payload }),
    emitV2,
    channelFactory: () => {
      channel = new ReplayChannel();
      return channel;
    },
    detectFn: async () => ({
      installed: true,
      version: '0.83.0',
      configPath: '/home/example/.pi/agent/settings.json',
      configPresent: true,
      ...detection,
    }),
  });
  return {
    adapter,
    events,
    get channel() {
      return channel;
    },
  };
}

export function recordingV2Sink(events: Recorded[]): FlowControlledAdapterEventSink {
  const record = (sessionId: string | null, payload: AdapterEvent) => {
    events.push({ sessionId, ...payload });
  };
  return {
    emitDurable: async (sessionId, payload) => record(sessionId, payload),
    emitCoalesced: record,
    tryEmitTransient: (sessionId, payload) => {
      record(sessionId, payload);
      return true;
    },
  };
}
