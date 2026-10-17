/**
 * Shared adapter conformance for an unexpected native binding exit.
 *
 * A pack proves it emits the explicit exit signal from its own fixture. This
 * helper then replays that exact signal through the Host to prove the active
 * durable turn reaches one failed terminal and rejects a later native result.
 */

import assert from 'node:assert/strict';

import { HarnessHost, type HostTransport } from '../../src/harness-host/host.js';
import type {
  AdapterEvent,
  AdapterSessionReady,
  HarnessAdapter,
} from '../../src/harness-host/adapter.js';
import type {
  HarnessCapabilities,
  HarnessEvent,
  HarnessHostToHost,
  HarnessId,
  HarnessInventoryItem,
} from '../../src/harness-host/protocol.js';

const CAPABILITIES: HarnessCapabilities = {
  terminalAssistantContract: 'optional', nativeReconciliation: 'none', authentication: 'native_cli',
  modelSelection: 'new_session',
  commandDiscovery: 'none',
  executableCommands: false,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: false,
};

const SESSION_ID = 'conformance-session';
const TURN_ID = 'conformance-turn';

class ConformanceAdapter implements HarnessAdapter {
  readonly adapterVersion = 'conformance/1.0.0';

  constructor(readonly harnessId: HarnessId) {}

  async detect(): Promise<HarnessInventoryItem> {
    return {
      harnessId: this.harnessId,
      displayName: 'Conformance',
      tier: 'A',
      detected: true,
      readiness: 'ready',
      capabilities: CAPABILITIES,
      configuration: [],
      models: [],
      adapterVersion: this.adapterVersion,
    };
  }

  async create(request: { sessionId: string; worktreePath: string; modelId?: string }): Promise<AdapterSessionReady> {
    return this.ready(request.sessionId, request.worktreePath, request.modelId ?? null);
  }

  async resume(request: { sessionId: string; worktreePath: string; nativeSessionId: string; modelId?: string }): Promise<AdapterSessionReady> {
    return this.ready(request.sessionId, request.worktreePath, request.modelId ?? null, request.nativeSessionId);
  }

  async send(): Promise<void> {}
  async invokeCommand(): Promise<void> {}
  async respond(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async close(): Promise<void> {}

  async probeConfiguration(targetId: string) {
    return { id: targetId, title: 'Conformance', kind: 'sign_in' as const, satisfied: true };
  }

  private ready(
    sessionId: string,
    worktreePath: string,
    modelId: string | null,
    nativeSessionId = `native-${sessionId}`,
  ): AdapterSessionReady {
    return {
      session: {
        sessionId,
        bindingGeneration: 1,
        nativeSessionId,
        worktreePath,
        modelId,
      },
      capabilities: CAPABILITIES,
      models: [],
      commands: [],
    };
  }
}

export async function assertUnexpectedBindingExitSettlesTurn(
  events: readonly unknown[],
  harnessId: HarnessId,
  bindingExit: NonNullable<AdapterEvent['bindingExit']>,
): Promise<void> {
  const exit = events.find((event): event is AdapterEvent => isBindingExit(event, bindingExit));
  assert.ok(exit, `expected ${harnessId} to emit bindingExit=${bindingExit}`);
  assert.equal(exit.bindingGeneration, 1, 'the exit must retain its binding generation');

  const frames: HarnessHostToHost[] = [];
  const transport: HostTransport = {
    send: (frame) => { frames.push(frame); },
    log: () => {},
  };
  const host = new HarnessHost({
    hostVersion: 'harness-host/conformance',
    adapters: [new ConformanceAdapter(harnessId)],
    transport,
  });

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'create',
    payload: {
      op: 'session.create',
      sessionId: SESSION_ID,
      threadId: 'conformance-thread',
      harnessId,
      worktreePath: '/tmp/exec-worktree',
    },
  }));
  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'send',
    payload: { op: 'session.send', sessionId: SESSION_ID, execTurnId: TURN_ID, text: 'run' },
  }));

  host.eventSink()(SESSION_ID, exit);
  await new Promise((resolve) => setImmediate(resolve));
  host.emit(SESSION_ID, 'late-terminal', {
    kind: 'turn',
    nativeTurnId: 'late-native-turn',
    status: 'completed',
  });

  const terminals = frames.flatMap((frame) => {
    if (frame.t !== 'event' || frame.envelope.event.kind !== 'turn') return [];
    return frame.envelope.event.status === 'started' ? [] : [frame.envelope];
  });
  assert.equal(terminals.length, 1, 'the exit must settle exactly one durable terminal');
  assert.equal(terminals[0]?.event.kind === 'turn' ? terminals[0].event.status : null, 'failed');
  assert.equal(terminals[0]?.execTurnId, TURN_ID);

  await host.shutdown();
}

function isBindingExit(
  value: unknown,
  expected: NonNullable<AdapterEvent['bindingExit']>,
): value is AdapterEvent {
  return value !== null
    && typeof value === 'object'
    && (value as { bindingExit?: unknown }).bindingExit === expected
    && typeof (value as { eventId?: unknown }).eventId === 'string'
    && typeof (value as { bindingGeneration?: unknown }).bindingGeneration === 'number'
    && isHarnessEvent((value as { event?: unknown }).event);
}

function isHarnessEvent(value: unknown): value is HarnessEvent {
  return value !== null && typeof value === 'object' && typeof (value as { kind?: unknown }).kind === 'string';
}
