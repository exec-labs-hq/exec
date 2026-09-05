/**
 * Cross-layer Pi lifecycle regression.
 *
 * This suite deliberately uses the real Pi adapter, Harness Host router,
 * generated protocol encoder, and flow-controlled event path.
 * Only the vendor process is deterministic: the fake channel emits documented
 * Pi RPC frames without calling a model or touching a worktree.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../../src/harness-host/adapter.js';
import { HarnessHost, type HostTransport } from '../../src/harness-host/host.js';
import { PiAdapter } from '../../src/harness-host/packs/pi/index.js';
import type { JsonRpcChannel } from '../../src/harness-host/transport/jsonRpc.js';
import type { HarnessHostToHost } from '../../src/harness-host/protocol.js';
import { assertTaskLifecycleContract } from './taskLifecycleContract.js';

const SESSION_ID = 'pi-multi-turn';
const EXEC_TURN_ID = 'exec-turn-1';

class DeterministicPiChannel implements JsonRpcChannel {
  private lineHandler: ((line: string) => void | Promise<void>) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;

  write(line: string): void {
    const request = JSON.parse(line) as Record<string, unknown>;
    if (request.id === undefined || typeof request.type !== 'string') return;
    const data = request.type === 'get_state'
      ? {
          model: { provider: 'anthropic', id: 'claude-sonnet-4-6' },
          isStreaming: false,
          sessionFile: '/tmp/exec-pi-integration/session.jsonl',
          sessionId: 'native-pi-session',
        }
      : request.type === 'get_available_models'
        ? { models: [] }
        : request.type === 'get_commands'
          ? { commands: [] }
          : {};
    void this.lineHandler?.(JSON.stringify({
      type: 'response',
      id: request.id,
      command: request.type,
      success: true,
      data,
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
    this.exitHandler?.('integration fixture closed');
  }
}

function request(id: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ t: 'request', id, payload });
}

test('a Pi tool iteration cannot settle or disown the surrounding Exec task', async () => {
  const channel = new DeterministicPiChannel();
  const frames: HarnessHostToHost[] = [];
  let eventSequence = 0;
  const transport: HostTransport = {
    send(frame) {
      frames.push(frame);
    },
    async sendEvent(_deliveryClass, _sessionId, _coalescedKey, createLine) {
      eventSequence += 1;
      frames.push(JSON.parse(createLine(eventSequence)) as HarnessHostToHost);
      return true;
    },
    trySendTransient(_sessionId, createLine) {
      eventSequence += 1;
      frames.push(JSON.parse(createLine(eventSequence)) as HarnessHostToHost);
      return true;
    },
    log() {},
  };

  let legacySink = (_sessionId: string | null, _event: AdapterEvent): void => {
    throw new Error('host event sink is not ready');
  };
  let flowSink: FlowControlledAdapterEventSink = {
    emitDurable: async () => { throw new Error('host event sink is not ready'); },
    emitCoalesced: () => { throw new Error('host event sink is not ready'); },
    tryEmitTransient: () => false,
  };
  const adapter = new PiAdapter({
    emit: (sessionId, event) => legacySink(sessionId, event),
    emitV2: {
      emitDurable: (sessionId, event) => flowSink.emitDurable(sessionId, event),
      emitCoalesced: (sessionId, event) => flowSink.emitCoalesced(sessionId, event),
      tryEmitTransient: (sessionId, event) => flowSink.tryEmitTransient(sessionId, event),
    },
    channelFactory: () => channel,
    detectFn: async () => ({
      installed: true,
      version: '0.83.0',
      configPath: '/tmp/exec-pi-integration/settings.json',
      configPresent: true,
    }),
  });
  const host = new HarnessHost({
    hostVersion: 'harness-host/integration',
    adapters: [adapter],
    transport,
    now: () => 1_786_646_000_000,
  });
  legacySink = host.eventSink();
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
    text: 'Read the package metadata and report its name.',
  }));

  const firstAssistant = {
    role: 'assistant',
    content: [
      { type: 'text', text: 'I will inspect the package metadata.' },
      { type: 'toolCall', id: 'tool-1', name: 'read', arguments: { path: 'package.json' } },
    ],
    timestamp: 1_786_646_001_000,
    stopReason: 'toolUse',
  };
  const finalAssistant = {
    role: 'assistant',
    content: [{ type: 'text', text: 'exec-core' }],
    timestamp: 1_786_646_002_000,
    stopReason: 'stop',
  };

  for (const frame of [
    { type: 'agent_start' },
    { type: 'turn_start' },
    { type: 'message_end', message: firstAssistant },
    { type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'read', args: { path: 'package.json' } },
    { type: 'tool_execution_end', toolCallId: 'tool-1', toolName: 'read', isError: false, result: { name: 'exec-core' } },
    { type: 'turn_end', message: firstAssistant, toolResults: [] },
    { type: 'turn_start' },
    { type: 'message_end', message: finalAssistant },
    { type: 'turn_end', message: finalAssistant, toolResults: [] },
    { type: 'agent_end', messages: [firstAssistant, finalAssistant], willRetry: false },
    { type: 'agent_settled' },
  ]) {
    await channel.replay(frame);
  }

  const events = frames.filter((frame) => frame.t === 'event');
  assertTaskLifecycleContract(
    events.map((frame) => ({
      event: frame.envelope.event,
      execTurnId: frame.envelope.execTurnId,
    })),
    { execTurnId: EXEC_TURN_ID, terminalStatus: 'completed' },
  );
  // Found by its content, not by its key: item identity is minted by Exec and
  // is deliberately not a function of any vendor field a test could predict.
  const finalAssistantIndex = events.findIndex((frame) =>
    frame.envelope.event.kind === 'item_upsert'
      && frame.envelope.event.semanticType === 'assistant.message'
      && frame.envelope.event.blocks.some((block) =>
        block.storage.kind === 'inline_text' && block.storage.text === 'exec-core')
  );
  const terminalIndex = events.findIndex((frame) =>
    frame.envelope.event.kind === 'turn' && frame.envelope.event.status === 'completed'
  );
  assert.ok(finalAssistantIndex >= 0, 'the final assistant item must be delivered');
  assert.ok(terminalIndex > finalAssistantIndex, 'terminal delivery must follow final assistant delivery');
  assert.deepEqual(
    events.map((frame) => frame.envelope.sequence),
    events.map((_, index) => index + 1),
    'the full event stream must stay gapless',
  );

  await host.shutdown();
});
