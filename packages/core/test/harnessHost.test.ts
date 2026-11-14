/**
 * Harness Host router behavior.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T3).
 *
 * Every test names the failure it prevents. The router is the component that
 * decides whether Exec stays honest about being a host rather than an agent, so
 * the first test is the one that proves the user's text is passed through
 * untouched.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  HarnessHost,
  type HostTransport,
} from '../src/harness-host/host.js';
import type { HarnessSessionOperationRecorder } from '../src/diagnostics/recorder.js';
import {
  AdapterError,
  type AdapterSession,
  type AdapterSessionReady,
  type HarnessAdapter,
} from '../src/harness-host/adapter.js';
import { HARNESS_PROTOCOL_VERSION, encodeFrame } from '../src/harness-host/codec.js';
import type {
  HarnessCapabilities,
  HarnessCommand,
  HarnessHostToHost,
  HarnessInventoryItem,
} from '../src/harness-host/protocol.js';

const CAPABILITIES: HarnessCapabilities = {
  terminalAssistantContract: 'optional', nativeReconciliation: 'none', authentication: 'native_cli',
  modelSelection: 'new_session',
  commandDiscovery: 'dynamic',
  executableCommands: true,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  questions: true,
  pluginsOrExtensions: false,
};

const COMMANDS: HarnessCommand[] = [
  { id: 'fake.review', slash: '/review', title: 'Review changes', executable: true },
  { id: 'fake.tui', slash: '/tui', title: 'Terminal only', executable: false },
];

class FakeAdapter implements HarnessAdapter {
  readonly harnessId: string;
  readonly adapterVersion = 'fake/1.0.0';
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;
  readonly sent: string[] = [];
  readonly invoked: Array<{ id: string; argumentText?: string }> = [];
  readonly closed: string[] = [];
  interrupts = 0;
  boundSessions: string[] = [];
  onBound?: (session: AdapterSession) => void;
  /** Resolves once `send` has been entered, so a test can observe true overlap. */
  sendEntered: Promise<void> = Promise.resolve();
  private announceSendEntered: () => void = () => {};
  private sendGate: Promise<void> | null = null;
  private openSendGate: () => void = () => {};
  detectCalls = 0;
  createCalls = 0;
  resumeCalls = 0;
  failDetect = false;
  failSend: AdapterError | null = null;
  failResume: AdapterError | null = null;
  throwOnSend = false;
  private readonly sessions = new Map<string, AdapterSession>();

  constructor(harnessId = 'fake') {
    this.harnessId = harnessId;
  }

  async detect(): Promise<HarnessInventoryItem> {
    this.detectCalls += 1;
    if (this.failDetect) throw new AdapterError('not_installed', 'Fake agent is not installed.');
    return {
      harnessId: this.harnessId,
      displayName: 'Fake',
      tier: 'A',
      detected: true,
      readiness: 'ready',
      capabilities: CAPABILITIES,
      configuration: [],
      adapterVersion: this.adapterVersion,
      models: [{ id: 'fake-1', displayName: 'Fake 1', isDefault: true }],
    };
  }

  private ready(session: AdapterSession): AdapterSessionReady {
    this.sessions.set(session.sessionId, session);
    return {
      session,
      capabilities: CAPABILITIES,
      models: [{ id: 'fake-1', displayName: 'Fake 1', isDefault: true }],
      commands: COMMANDS,
    };
  }

  /** Simulates adapter-owned metadata changing after the Host bound a session. */
  mutateLiveSession(
    sessionId: string,
    changes: Partial<Pick<AdapterSession, 'modelId' | 'worktreePath'>>,
  ): void {
    const session = this.sessions.get(sessionId);
    assert.ok(session, `expected fake session ${sessionId} to exist`);
    Object.assign(session, changes);
  }

  async create(request: {
    sessionId: string;
    worktreePath: string;
    modelId?: string;
  }): Promise<AdapterSessionReady> {
    this.createCalls += 1;
    return this.ready({
      bindingGeneration: 1, sessionId: request.sessionId,
      nativeSessionId: `native-${request.sessionId}`,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
    });
  }

  async resume(request: {
    sessionId: string;
    worktreePath: string;
    nativeSessionId: string;
    modelId?: string;
  }): Promise<AdapterSessionReady> {
    this.resumeCalls += 1;
    if (this.failResume) throw this.failResume;
    return this.ready({
      bindingGeneration: 1, sessionId: request.sessionId,
      nativeSessionId: request.nativeSessionId,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
    });
  }

  bound(session: AdapterSession): void {
    this.boundSessions.push(session.sessionId);
    this.onBound?.(session);
  }

  /** Hold `send` open so a second frame can arrive while the first is running. */
  blockSend(): void {
    this.sendEntered = new Promise((resolve) => {
      this.announceSendEntered = resolve;
    });
    this.sendGate = new Promise((resolve) => {
      this.openSendGate = resolve;
    });
  }

  releaseSend(): void {
    this.openSendGate();
    this.sendGate = null;
  }

  async send(_session: AdapterSession, exactText: string): Promise<void> {
    if (this.failSend) throw this.failSend;
    if (this.throwOnSend) throw new Error('/Users/secret/path exploded with token abc123');
    this.sent.push(exactText);
    if (this.sendGate) {
      this.announceSendEntered();
      await this.sendGate;
    }
  }

  async invokeCommand(
    _session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
  ): Promise<void> {
    this.invoked.push({ id: command.id, argumentText });
  }

  async respond(): Promise<void> {}

  async interrupt(): Promise<void> {
    this.interrupts += 1;
  }

  async close(session: AdapterSession): Promise<void> {
    this.closed.push(session.sessionId);
  }

  async probeConfiguration(targetId: string) {
    return { id: targetId, title: 'Fake target', kind: 'sign_in' as const, satisfied: true };
  }
}

interface Harness {
  host: HarnessHost;
  adapter: FakeAdapter;
  frames: HarnessHostToHost[];
  logs: string[];
  sessionOperations: Parameters<HarnessSessionOperationRecorder['sessionOperation']>[0][];
}

function setup(): Harness {
  const frames: HarnessHostToHost[] = [];
  const logs: string[] = [];
  const sessionOperations: Parameters<HarnessSessionOperationRecorder['sessionOperation']>[0][] = [];
  const transport: HostTransport = {
    send: (frame) => { frames.push(frame); },
    log: (message) => logs.push(message),
  };
  const adapter = new FakeAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport,
    sessionOperationRecorder: {
      sessionOperation: (outcome) => sessionOperations.push(outcome),
    },
    now: () => 1_700_000_000_000,
  });
  return { host, adapter, frames, logs, sessionOperations };
}

function line(frame: unknown): string {
  return JSON.stringify(frame);
}

async function openSession(
  harness: Harness,
  sessionId = 'conversation-1',
  transcriptProtocol?: 'v1' | 'v2',
): Promise<void> {
  await harness.host.handleLine(
    line({
      t: 'request',
      id: `create-${sessionId}`,
      payload: {
        op: 'session.create',
        sessionId,
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        ...(transcriptProtocol === undefined ? {} : { transcriptProtocol }),
      },
    }),
  );
}

test('a canonical task carrier enters the durable V2 lane', async () => {
  const frames: HarnessHostToHost[] = [];
  const deliveryClasses: string[] = [];
  const adapter = new FakeAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport: {
      send: (frame) => { frames.push(frame); },
      sendEvent: async (deliveryClass, _sessionId, _key, createLine) => {
        deliveryClasses.push(deliveryClass);
        frames.push(JSON.parse(createLine(1)) as HarnessHostToHost);
        return true;
      },
      log: () => {},
    },
    now: () => 1_700_000_000_000,
  });
  const harness: Harness = { host, adapter, frames, logs: [], sessionOperations: [] };
  await openSession(harness, 'conversation-task', 'v2');

  await host.flowControlledEventSink().emitDurable('conversation-task', {
    eventId: 'child-planner-started',
    bindingGeneration: 1,
    event: { kind: 'usage', scope: 'thread', aggregation: 'cumulative' },
    runtime: {
      type: 'task.started',
      payload: {
        taskId: 'child-planner',
        spawnTurnId: 'exec-parent-turn',
        taskLabel: 'Planner',
        taskStatus: 'working',
      },
    },
  });

  assert.deepEqual(deliveryClasses, ['durable']);
  const taskEvent = frames.find((frame) => frame.t === 'event');
  assert.equal(taskEvent?.t, 'event');
  if (taskEvent?.t === 'event') assert.equal(taskEvent.envelope.runtime?.type, 'task.started');
});

function responses(harness: Harness) {
  return harness.frames.filter((frame) => frame.t === 'response');
}

function events(harness: Harness) {
  return harness.frames.filter((frame) => frame.t === 'event');
}

test('the handshake answers ready with the compiled pack list', async () => {
  const harness = setup();

  await harness.host.handleLine(line({ t: 'hello', v: HARNESS_PROTOCOL_VERSION }));

  assert.equal(harness.frames.length, 1);
  const ready = harness.frames[0];
  assert.equal(ready.t, 'ready');
  if (ready.t !== 'ready') return;
  assert.equal(ready.v, HARNESS_PROTOCOL_VERSION);
  assert.deepEqual(ready.packs, ['fake']);
});

/**
 * A version mismatch means the two sides disagree about the meaning of every
 * later frame. Answering `ready` anyway would produce silent misbehavior.
 */
test('a protocol version mismatch is fatal rather than optimistic', async () => {
  const harness = setup();

  await harness.host.handleLine(line({ t: 'hello', v: HARNESS_PROTOCOL_VERSION + 1 }));

  const fatal = harness.frames[0];
  assert.equal(fatal.t, 'fatal');
  if (fatal.t === 'fatal') {
    assert.doesNotMatch(fatal.message, /protocol|version \d/i, 'copy must stay user-facing');
  }
});

/** The whole product decision, in one assertion. */
test('the user text reaches the adapter byte for byte', async () => {
  const harness = setup();
  await openSession(harness);
  const exact = '  Fix /auth   and keep\nthe tests green. \u{1F600}';

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-1',
      payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: exact },
    }),
  );

  assert.deepEqual(harness.adapter.sent, [exact]);
});

test('a created session is reported with its binding, capabilities, models, and commands', async () => {
  const harness = setup();

  await openSession(harness);

  const response = responses(harness)[0];
  assert.equal(response.t, 'response');
  if (response.t !== 'response' || !response.payload) return;
  assert.equal(response.ok, true);
  assert.equal(response.payload.op, 'session.ready');
  if (response.payload.op !== 'session.ready') return;
  assert.equal(response.payload.binding.harnessId, 'fake');
  assert.equal(response.payload.binding.nativeSessionId, 'native-conversation-1');
  assert.equal(response.payload.binding.adapterVersion, 'fake/1.0.0');
  assert.equal(response.payload.binding.phase, 'ready');
  assert.deepEqual(response.payload.commands, COMMANDS);
  assert.deepEqual(harness.adapter.boundSessions, ['conversation-1']);
});

/**
 * Regression: the reordered-id false recovery screen.
 *
 * The desktop's reserved priority lane may overtake the ordinary lane, so a
 * lower-numbered id can arrive second. It is a distinct request, not a replay. Dropping it left
 * its caller with no terminal response, and the renderer watchdog then reported
 * the whole application as unavailable.
 *
 * Card A: `planning/features/2026-08-12-harness-request-admission-correctness.md`.
 */
test('a lower-numbered request id arriving later is still answered', async () => {
  const harness = setup();

  await harness.host.handleLine(line({ t: 'request', id: 'r2', payload: { op: 'inventory.refresh' } }));
  await harness.host.handleLine(line({ t: 'request', id: 'r1', payload: { op: 'inventory.refresh' } }));

  assert.deepEqual(
    responses(harness).map((frame) => (frame.t === 'response' ? frame.id : '')),
    ['r2', 'r1'],
    'admission must decide on identity, never on numeric order',
  );
  assert.equal(
    harness.logs.some((message) => message.includes('duplicate request id')),
    false,
    'an id that was never seen is not a replay',
  );
});

test('a delayed unseen id survives more than the former reorder window', async () => {
  const harness = setup();

  for (let ordinal = 2; ordinal <= 1_027; ordinal += 1) {
    await harness.host.handleLine(
      line({ t: 'request', id: `r${ordinal}`, payload: { op: 'inventory.refresh' } }),
    );
  }
  await harness.host.handleLine(
    line({ t: 'request', id: 'r1', payload: { op: 'inventory.refresh' } }),
  );

  assert.ok(
    responses(harness).some((frame) => frame.t === 'response' && frame.id === 'r1'),
    'capacity management must never turn an unseen request into a duplicate',
  );
});

/**
 * Admission state must be bounded by work in flight, not by process lifetime.
 * A capacity constant with an eviction policy would reintroduce a window in
 * which a real duplicate is executed twice.
 */
test('admission state is released when work settles', async () => {
  const harness = setup();

  for (let index = 1; index <= 200; index += 1) {
    await harness.host.handleLine(
      line({ t: 'request', id: `r${index}`, payload: { op: 'inventory.refresh' } }),
    );
  }

  assert.equal(responses(harness).length, 200);
  assert.equal(harness.host.admissionDepth, 0, 'settled ids must not be retained');
});

/**
 * A duplicate that is still executing must not be answered.
 *
 * The desktop holds exactly one waiter per correlation id. A competing frame
 * would settle the original legitimate caller with the wrong outcome while its
 * real execution continued, which is worse than the silence it replaced.
 */
test('an in-flight duplicate id is counted, never answered, never executed', async () => {
  const harness = setup();
  await openSession(harness);
  harness.adapter.blockSend();

  const inFlight = harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-1',
      payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: 'first' },
    }),
  );
  await harness.adapter.sendEntered;
  const before = responses(harness).length;

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-1',
      payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: 'second' },
    }),
  );

  assert.equal(responses(harness).length, before, 'the in-flight original owns the only response');
  harness.adapter.releaseSend();
  await inFlight;

  assert.deepEqual(harness.adapter.sent, ['first'], 'a duplicate must not execute twice');
  const settled = responses(harness).filter((frame) => frame.t === 'response' && frame.id === 'send-1');
  assert.equal(settled.length, 1, 'exactly one terminal response per correlation id');
  assert.equal(settled[0]?.t === 'response' && settled[0].ok, true, 'the original outcome must win');
  assert.equal(
    harness.logs.some((message) => message.includes('duplicate request id send-1')),
    true,
    'a duplicate is a payload-free diagnostic, not silence',
  );
});

/**
 * Silence is not a terminal outcome. Every admitted id must be answered while
 * the transport is live, including when the adapter throws and when the host is
 * shutting down, or a caller waits for its full deadline for nothing.
 */
test('every admitted id is answered while the transport is live', async () => {
  const harness = setup();
  await openSession(harness);
  harness.adapter.throwOnSend = true;

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-throw',
      payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: 'x' },
    }),
  );
  await harness.host.shutdown();
  await harness.host.handleLine(
    line({ t: 'request', id: 'after-shutdown', payload: { op: 'inventory.refresh' } }),
  );

  for (const id of ['send-throw', 'after-shutdown']) {
    const settled = responses(harness).filter((frame) => frame.t === 'response' && frame.id === id);
    assert.equal(settled.length, 1, `${id} must receive exactly one terminal response`);
    assert.equal(settled[0]?.t === 'response' && settled[0].ok, false);
  }
  assert.equal(harness.host.admissionDepth, 0, 'admission state must not leak on failure paths');
});

/**
 * The host correlates on request id. A second response would settle whichever
 * later call happened to reuse the id, which is worse than dropping it.
 */
test('a duplicate request id is dropped rather than answered twice', async () => {
  const harness = setup();
  await openSession(harness);
  const duplicate = line({
    t: 'request',
    id: 'send-1',
    payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: 'first' },
  });

  await harness.host.handleLine(duplicate);
  await harness.host.handleLine(duplicate);

  assert.deepEqual(harness.adapter.sent, ['first']);
  assert.equal(responses(harness).filter((frame) => frame.t === 'response').length, 2);
});

test('a request for an unknown session fails as retryable instead of throwing', async () => {
  const harness = setup();

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-1',
      payload: { op: 'session.send', sessionId: 'ghost', execTurnId: 'turn-1', text: 'hello' },
    }),
  );

  const response = responses(harness)[0];
  assert.equal(response.t, 'response');
  if (response.t !== 'response') return;
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'unknown_session');
  assert.equal(response.error?.retryable, true);
});

/**
 * A terminal-only command must not be executed just because it was discovered.
 * Pretending is exactly the dishonesty the capability model exists to prevent.
 */
test('a command the harness declared non-executable is refused', async () => {
  const harness = setup();
  await openSession(harness);

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'cmd-1',
      payload: {
        op: 'session.invoke_command',
        sessionId: 'conversation-1',
        execTurnId: 'turn-1',
        commandId: 'fake.tui',
        commandSlash: '/tui',
      },
    }),
  );

  assert.deepEqual(harness.adapter.invoked, []);
  const response = responses(harness).at(-1);
  assert.equal(response?.t, 'response');
  if (response?.t !== 'response') return;
  assert.equal(response.error?.code, 'unsupported_capability');
});

test('an executable command is invoked with its exact native argument text', async () => {
  const harness = setup();
  await openSession(harness);

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'cmd-1',
      payload: {
        op: 'session.invoke_command',
        sessionId: 'conversation-1',
        execTurnId: 'turn-1',
        commandId: 'fake.review',
        commandSlash: '/review',
        argumentText: 'HEAD~1',
      },
    }),
  );

  assert.deepEqual(harness.adapter.invoked, [{ id: 'fake.review', argumentText: 'HEAD~1' }]);
});

test('a command display token must match the host-declared command id', async () => {
  const harness = setup();
  await openSession(harness);

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'cmd-mismatch',
      payload: {
        op: 'session.invoke_command',
        sessionId: 'conversation-1',
        execTurnId: 'turn-1',
        commandId: 'fake.review',
        commandSlash: '/deploy',
      },
    }),
  );

  assert.deepEqual(harness.adapter.invoked, []);
  const response = responses(harness).at(-1);
  if (response?.t === 'response') assert.equal(response.error?.code, 'invalid_request');
});

test('a blocked adapter lifecycle call does not delay another adapter session', async () => {
  let releaseCreate!: () => void;
  let signalCreateStarted!: () => void;
  const createStarted = new Promise<void>((resolve) => { signalCreateStarted = resolve; });
  const createMayFinish = new Promise<void>((resolve) => { releaseCreate = resolve; });
  const blocked = new FakeAdapter('blocked');
  const originalCreate = blocked.create.bind(blocked);
  blocked.create = async (request) => {
    signalCreateStarted();
    await createMayFinish;
    return originalCreate(request);
  };
  const ready = new FakeAdapter('ready');
  const frames: HarnessHostToHost[] = [];
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [blocked, ready],
    transport: { send: (frame) => { frames.push(frame); }, log: () => {} },
    now: () => 1_700_000_000_000,
  });

  await host.handleLine(line({
    t: 'request', id: 'create-ready', payload: {
      op: 'session.create', sessionId: 'ready-session', threadId: 'thread-1',
      harnessId: 'ready', worktreePath: '/tmp/ready',
    },
  }));
  const blockedCreate = host.handleLine(line({
    t: 'request', id: 'create-blocked', payload: {
      op: 'session.create', sessionId: 'blocked-session', threadId: 'thread-1',
      harnessId: 'blocked', worktreePath: '/tmp/blocked',
    },
  }));
  await createStarted;

  await host.handleLine(line({
    t: 'request', id: 'respond-ready', payload: {
      op: 'session.respond', sessionId: 'ready-session', nativeRequestId: 'approval-1', response: {},
    },
  }));
  assert.ok(
    frames.some((frame) => frame.t === 'response' && frame.id === 'respond-ready' && frame.ok),
    'a ready adapter session must not wait for another adapter lifecycle call',
  );

  releaseCreate();
  await blockedCreate;
});

/**
 * A plugin load can change the command list mid-session. Invoking a command the
 * harness has withdrawn must fail rather than reach the adapter.
 */
test('a withdrawn command is refused after commands_changed', async () => {
  const harness = setup();
  await openSession(harness);

  harness.host.emit('conversation-1', 'native-1', { kind: 'commands_changed', commands: [] });
  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'cmd-1',
      payload: {
        op: 'session.invoke_command',
        sessionId: 'conversation-1',
        execTurnId: 'turn-1',
        commandId: 'fake.review',
        commandSlash: '/review',
      },
    }),
  );

  assert.deepEqual(harness.adapter.invoked, []);
  const response = responses(harness).at(-1);
  if (response?.t === 'response') assert.equal(response.error?.code, 'invalid_request');
});

test('event sequences are gapless and counted per session and per host scope', async () => {
  const harness = setup();
  await openSession(harness, 'conversation-1');
  await openSession(harness, 'conversation-2');

  harness.host.emit('conversation-1', 'a1', { kind: 'phase_changed', phase: 'working' });
  harness.host.emit('conversation-2', 'b1', { kind: 'phase_changed', phase: 'working' });
  harness.host.emit('conversation-1', 'a2', { kind: 'phase_changed', phase: 'idle' });
  harness.host.emit(null, 'h1', { kind: 'inventory_changed', items: [] });
  harness.host.emit(null, 'h2', { kind: 'inventory_changed', items: [] });

  const observed = events(harness).map((frame) =>
    frame.t === 'event' ? [frame.envelope.sessionId, frame.envelope.sequence] : null,
  );
  assert.deepEqual(observed, [
    ['conversation-1', 1],
    ['conversation-2', 1],
    ['conversation-1', 2],
    [null, 1],
    [null, 2],
  ]);
});

test('the runtime projection uses the resolved Exec turn correlation, never an adapter turn id', async () => {
  const harness = setup();
  await openSession(harness);
  await harness.host.handleLine(line({
    t: 'request',
    id: 'send-1',
    payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'exec-turn-1', text: 'go' },
  }));

  harness.host.emit(
    'conversation-1',
    'native-event-1',
    { kind: 'turn', nativeTurnId: 'vendor-turn-1', status: 'started' },
    1,
    undefined,
    { type: 'turn.started', turnId: 'adapter-turn-1', payload: { status: 'started' } },
  );

  const frame = events(harness).at(-1);
  assert.equal(frame?.t, 'event');
  if (frame?.t !== 'event') return;
  assert.equal(frame.envelope.execTurnId, 'exec-turn-1');
  assert.equal(frame.envelope.runtime?.turnId, 'exec-turn-1');
});

/**
 * A late event from a session the user already closed must not reach the
 * renderer, and must not burn a sequence number the next session needs.
 */
test('an event for a closed session is dropped and does not consume a sequence', async () => {
  const harness = setup();
  await openSession(harness);
  harness.host.emit('conversation-1', 'a1', { kind: 'phase_changed', phase: 'working' });

  await harness.host.handleLine(
    line({ t: 'request', id: 'close-1', payload: { op: 'session.close', sessionId: 'conversation-1' } }),
  );
  harness.host.emit('conversation-1', 'a2', { kind: 'phase_changed', phase: 'idle' });

  assert.equal(events(harness).length, 1, 'a stale event must not be published');
  await openSession(harness);
  harness.host.emit('conversation-1', 'b1', { kind: 'phase_changed', phase: 'working' });
  const last = events(harness).at(-1);
  if (last?.t === 'event') {
    assert.equal(last.envelope.sequence, 1, 'a reused id starts a fresh sequence');
  }
});

/** Closing something this process never opened is normal after a restart. */
test('closing an unknown session succeeds instead of failing', async () => {
  const harness = setup();

  await harness.host.handleLine(
    line({ t: 'request', id: 'close-1', payload: { op: 'session.close', sessionId: 'ghost' } }),
  );

  const response = responses(harness)[0];
  if (response?.t === 'response') assert.equal(response.ok, true);
});

test('closing a session releases its native resources exactly once', async () => {
  const harness = setup();
  await openSession(harness);
  const close = line({
    t: 'request',
    id: 'close-1',
    payload: { op: 'session.close', sessionId: 'conversation-1' },
  });

  await harness.host.handleLine(close);
  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'close-2',
      payload: { op: 'session.close', sessionId: 'conversation-1' },
    }),
  );

  assert.deepEqual(harness.adapter.closed, ['conversation-1']);
});

/**
 * An internal exception can carry a path, a command line, or a token. None of
 * those may reach the renderer.
 */
test('an unexpected adapter exception never leaks its message to the renderer', async () => {
  const harness = setup();
  await openSession(harness);
  harness.adapter.throwOnSend = true;

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-1',
      payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: 'go' },
    }),
  );

  const response = responses(harness).at(-1);
  assert.equal(response?.t, 'response');
  if (response?.t !== 'response') return;
  assert.equal(response.error?.code, 'internal_error');
  assert.doesNotMatch(String(response.error?.message), /secret|abc123|\//);
});

/**
 * One misbehaving vendor must not blank the whole Agents page. An errored harness
 * is reported with a reason so the UI can explain it.
 */
test('a harness whose detection throws is reported as errored, not omitted', async () => {
  const harness = setup();
  harness.adapter.failDetect = true;

  await harness.host.handleLine(
    line({ t: 'request', id: 'inv-1', payload: { op: 'inventory.refresh' } }),
  );

  const response = responses(harness)[0];
  assert.equal(response?.t, 'response');
  if (response?.t !== 'response' || !response.payload) return;
  assert.equal(response.ok, true, 'a refresh must not fail because one vendor did');
  assert.equal(response.payload.op, 'inventory.refresh');
  if (response.payload.op !== 'inventory.refresh') return;
  assert.equal(response.payload.items.length, 1);
  assert.equal(response.payload.items[0].readiness, 'error');
  assert.ok(response.payload.items[0].readinessDetail);
});

test('a malformed line is reported as a diagnostic and never crashes the host', async () => {
  const harness = setup();

  await harness.host.handleLine('not json');
  await harness.host.handleLine('{"t":"telepathy"}');
  await harness.host.handleLine('   ');
  await openSession(harness);

  assert.equal(harness.frames.filter((frame) => frame.t === 'response').length, 1);
  assert.equal(harness.logs.length, 2, 'blank lines are not a fault');
  assert.match(harness.logs[1], /unknown frame type/);
});

test('shutdown closes every open session even when one adapter refuses', async () => {
  const harness = setup();
  await openSession(harness, 'conversation-1');
  await openSession(harness, 'conversation-2');
  let calls = 0;
  harness.adapter.close = async (session: AdapterSession) => {
    calls += 1;
    if (session.sessionId === 'conversation-1') throw new Error('wedged vendor process');
    harness.adapter.closed.push(session.sessionId);
  };

  await harness.host.handleLine(line({ t: 'shutdown' }));

  assert.equal(calls, 2, 'one wedged adapter must not block the others');
  assert.deepEqual(harness.adapter.closed, ['conversation-2']);
  assert.equal(harness.host.isShuttingDown, true);
});

test('requests after shutdown are refused rather than reaching an adapter', async () => {
  const harness = setup();
  await openSession(harness);
  await harness.host.handleLine(line({ t: 'shutdown' }));

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-1',
      payload: { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: 'too late' },
    }),
  );

  assert.deepEqual(harness.adapter.sent, []);
  const response = responses(harness).at(-1);
  if (response?.t === 'response') assert.equal(response.ok, false);
});

test('every frame the host emits is a single valid NDJSON line', async () => {
  const harness = setup();
  await harness.host.handleLine(line({ t: 'hello', v: HARNESS_PROTOCOL_VERSION }));
  await openSession(harness);
  harness.host.emit('conversation-1', 'a1', {
    kind: 'message_completed',
    itemId: 'item-1',
    text: 'line one\nline two',
  });

  for (const frame of harness.frames) {
    const encoded = encodeFrame(frame);
    assert.ok(!encoded.includes('\n'), 'a frame must never contain a raw newline');
    assert.doesNotThrow(() => JSON.parse(encoded));
  }
});

test('an interrupt reaches the adapter on the session it names', async () => {
  const harness = setup();
  await openSession(harness);

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'int-1',
      payload: { op: 'session.interrupt', sessionId: 'conversation-1' },
    }),
  );

  assert.equal(harness.adapter.interrupts, 1);
});

test('resume rebinds to the vendor session id the ledger recorded', async () => {
  const harness = setup();

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-1',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'thread_abc',
      },
    }),
  );

  const response = responses(harness)[0];
  if (response?.t !== 'response' || response.payload?.op !== 'session.ready') {
    assert.fail('resume must produce a ready session');
  }
  assert.equal(response.payload.binding.nativeSessionId, 'thread_abc');
});

test('a missing native session preserves the saved identity and reports the failure', async () => {
  const harness = setup();
  harness.adapter.failResume = new AdapterError(
    'unknown_session',
    'The prior native session is gone.',
    true,
  );

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-after-host-restart',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-before-restart',
      },
    }),
  );

  const response = responses(harness).at(-1);
  if (response?.t !== 'response') assert.fail('the missing session must report its failure');
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'unknown_session');
  assert.equal(harness.adapter.resumeCalls, 1);
  assert.equal(harness.adapter.createCalls, 0);
});

test('a resume request reattaches the saved native history', async () => {
  const harness = setup();

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-saved-history',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-before-restart',
      },
    }),
  );

  const response = responses(harness).at(-1);
  if (response?.t !== 'response' || response.payload?.op !== 'session.ready') {
    assert.fail('a resume request must reattach the saved native session');
  }
  assert.equal(response.payload.binding.nativeSessionId, 'native-before-restart');
  assert.equal(harness.adapter.resumeCalls, 1);
  assert.equal(harness.adapter.createCalls, 0);
});

test('a genuine resume failure does not create a replacement attachment', async () => {
  const harness = setup();
  harness.adapter.failResume = new AdapterError(
    'native_protocol_error',
    'The coding agent rejected the resume.',
    true,
  );

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-agent-failure',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-before-restart',
      },
    }),
  );

  const response = responses(harness).at(-1);
  if (response?.t !== 'response') assert.fail('the failed resume must settle');
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'native_protocol_error');
  assert.equal(harness.adapter.resumeCalls, 1);
  assert.equal(harness.adapter.createCalls, 0);
});

test('a matching duplicate resume reuses the live binding without contacting the adapter', async () => {
  const harness = setup();
  await openSession(harness);

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-live-binding',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-conversation-1',
      },
    }),
  );

  const response = responses(harness).at(-1);
  if (response?.t !== 'response' || response.payload?.op !== 'session.ready') {
    assert.fail('a matching duplicate resume must return the existing ready binding');
  }
  assert.equal(harness.adapter.resumeCalls, 0, 'the live binding must avoid a second native resume');
  assert.equal(response.payload.binding.bindingGeneration, 1, 'duplicate admission must preserve generation');
  assert.equal((response.payload as { reused?: boolean }).reused, true);
  assert.deepEqual(harness.adapter.closed, [], 'duplicate admission must not retire the live binding');
  assert.deepEqual(harness.sessionOperations, [
    { operation: 'session.create', outcomeCode: 'ready', requestId: 'create-conversation-1', durationMs: 0 },
    { operation: 'session.resume', outcomeCode: 'reused', requestId: 'resume-live-binding', durationMs: 0 },
  ]);
});

test('a matching duplicate resume uses the Host-captured identity after adapter metadata changes', async () => {
  const harness = setup();
  await openSession(harness);
  harness.adapter.mutateLiveSession('conversation-1', {
    modelId: 'vendor-pinned-model',
    worktreePath: '/private/var/folders/normalized-worktree',
  });

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-after-vendor-metadata-change',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-conversation-1',
        modelId: 'selected-model-alias',
      },
    }),
  );

  const response = responses(harness).at(-1);
  if (response?.t !== 'response' || response.payload?.op !== 'session.ready') {
    assert.fail('adapter metadata changes must not turn a matching resume into a conflict');
  }
  assert.equal((response.payload as { reused?: boolean }).reused, true);
  assert.equal(harness.adapter.resumeCalls, 0);
});

for (const identityCase of [
  ['harness id', { harnessId: 'other' }],
  ['thread id', { threadId: 'thread-other' }],
  ['worktree path', { worktreePath: '/Users/example/exec/worktrees/repo/wt-other' }],
  ['native session id', { nativeSessionId: 'native-other' }],
  ['transcript protocol', { transcriptProtocol: 'v2' }],
] as const) {
  test(`a duplicate resume with a different ${identityCase[0]} is refused before adapter invocation`, async () => {
    const harness = setup();
    await openSession(harness);

    await harness.host.handleLine(
      line({
        t: 'request',
        id: `resume-identity-${identityCase[0].replaceAll(' ', '-')}`,
        payload: {
          op: 'session.resume',
          sessionId: 'conversation-1',
          threadId: 'thread-1',
          harnessId: 'fake',
          worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
          nativeSessionId: 'native-conversation-1',
          ...identityCase[1],
        },
      }),
    );

    const response = responses(harness).at(-1);
    if (response?.t !== 'response') assert.fail('identity conflict must settle the request');
    assert.equal(response.ok, false);
    assert.equal(response.error?.code, 'invalid_request');
    assert.equal(harness.adapter.resumeCalls, 0);
  });
}

test('a reused idle ready response equals the original attachment except for its reuse marker', async () => {
  const harness = setup();
  await openSession(harness);
  const original = responses(harness).at(-1);
  if (original?.t !== 'response' || original.payload?.op !== 'session.ready') {
    assert.fail('session creation must produce a ready response');
  }

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-equal-ready-payload',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-conversation-1',
      },
    }),
  );

  const reused = responses(harness).at(-1);
  if (reused?.t !== 'response' || reused.payload?.op !== 'session.ready') {
    assert.fail('duplicate resume must return the existing ready result');
  }
  assert.equal((reused.payload as { reused?: boolean }).reused, true);
  assert.deepEqual(
    { ...reused.payload, reused: false },
    original.payload,
    'a matching idle resume must be the original ready payload except for its explicit reuse marker',
  );
});

test('a reused ready response reports the live phase and current catalogs from the shared builder', async () => {
  const harness = setup();
  await openSession(harness);
  const currentModels = [{ id: 'fake-2', displayName: 'Fake 2', isDefault: true }];
  const currentCommands = [{ id: 'fake.current', slash: '/current', title: 'Current command', executable: true }];
  harness.host.emit('conversation-1', 'models-current', { kind: 'models_changed', models: currentModels });
  harness.host.emit('conversation-1', 'commands-current', { kind: 'commands_changed', commands: currentCommands });
  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-in-flight-turn',
      payload: {
        op: 'session.send',
        sessionId: 'conversation-1',
        execTurnId: 'turn-in-flight',
        text: 'keep working',
      },
    }),
  );

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-in-flight-turn',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-conversation-1',
      },
    }),
  );

  const reused = responses(harness).at(-1);
  if (reused?.t !== 'response' || reused.payload?.op !== 'session.ready') {
    assert.fail('duplicate resume must return the existing ready result');
  }
  assert.equal((reused.payload as { reused?: boolean }).reused, true);
  assert.equal(reused.payload.binding.phase, 'working');
  assert.deepEqual(reused.payload.models, currentModels);
  assert.deepEqual(reused.payload.commands, currentCommands);
});

test('a duplicate create is refused before it can replace a live binding', async () => {
  const harness = setup();
  await openSession(harness);

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'create-duplicate-binding',
      payload: {
        op: 'session.create',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
      },
    }),
  );

  const response = responses(harness).at(-1);
  if (response?.t !== 'response') assert.fail('duplicate create must settle the request');
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'invalid_request');
  assert.equal(harness.sessionOperations.at(-1)?.outcomeCode, 'duplicate_create');
  assert.equal(harness.adapter.createCalls, 1, 'the duplicate must not create a second native session');
  assert.deepEqual(harness.adapter.closed, [], 'the original binding must remain attached');
});

test('a mismatched duplicate resume is refused before it can replace the live binding', async () => {
  const harness = setup();
  await openSession(harness);

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-mismatched-binding',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'another-native-conversation',
      },
    }),
  );

  const response = responses(harness).at(-1);
  if (response?.t !== 'response') assert.fail('duplicate admission must settle the request');
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'invalid_request');
  assert.equal(harness.adapter.resumeCalls, 0, 'a conflict must not contact the native adapter');
  assert.deepEqual(harness.sessionOperations.at(-1), {
    operation: 'session.resume',
    outcomeCode: 'identity_conflict',
    requestId: 'resume-mismatched-binding',
    durationMs: 0,
  });

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-existing-binding',
      payload: {
        op: 'session.send',
        sessionId: 'conversation-1',
        execTurnId: 'turn-after-conflict',
        text: 'still attached',
      },
    }),
  );
  assert.deepEqual(harness.adapter.sent, ['still attached'], 'the original binding must remain usable');
});

test('duplicate admission for one binding does not block another binding', async () => {
  const harness = setup();
  await openSession(harness, 'conversation-1');
  await openSession(harness, 'conversation-2');

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'resume-conversation-1',
      payload: {
        op: 'session.resume',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'fake',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
        nativeSessionId: 'native-conversation-1',
      },
    }),
  );

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'send-conversation-2',
      payload: {
        op: 'session.send',
        sessionId: 'conversation-2',
        execTurnId: 'turn-conversation-2',
        text: 'independent binding',
      },
    }),
  );
  assert.equal(harness.adapter.resumeCalls, 0);
  assert.deepEqual(harness.adapter.sent, ['independent binding']);
});

test('an unknown harness id is refused with a user-safe message', async () => {
  const harness = setup();

  await harness.host.handleLine(
    line({
      t: 'request',
      id: 'create-1',
      payload: {
        op: 'session.create',
        sessionId: 'conversation-1',
        threadId: 'thread-1',
        harnessId: 'not_a_harness',
        worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
      },
    }),
  );

  const response = responses(harness)[0];
  if (response?.t !== 'response') assert.fail('expected a response');
  assert.equal(response.ok, false);
  assert.equal(response.error?.code, 'unknown_harness');
});

test('no adapter can put a blank tool name on the wire', async () => {
  const harness = setup();
  await openSession(harness, 'conversation-1');
  const item = (title: string | undefined) => ({
    kind: 'item_upsert' as const,
    canonicalKey: 'tool/call-1',
    semanticType: 'tool.call',
    revision: 0,
    normalizedStatus: 'working' as const,
    blocks: [],
    ...(title === undefined ? {} : { title }),
  });

  harness.host.emit('conversation-1', 'a1', { kind: 'activity', itemId: 'call-1', label: '', status: 'started' });
  harness.host.emit('conversation-1', 'a2', { kind: 'activity', itemId: 'call-2', label: '  ', status: 'started' });
  harness.host.emit('conversation-1', 'a3', { kind: 'activity', itemId: 'call-3', label: ' Ran tests ', status: 'started' });
  harness.host.emit('conversation-1', 'u1', item(''));
  harness.host.emit('conversation-1', 'u2', item('   '));
  harness.host.emit('conversation-1', 'u3', item(' Update README '));
  harness.host.emit('conversation-1', 'u4', item(undefined));

  const sent = events(harness).map((frame) => frame.envelope.event);
  const labels = sent.flatMap((event) => event.kind === 'activity' ? [event.label] : []);
  assert.deepEqual(labels, ['Tool call', 'Tool call', 'Ran tests']);
  const titles = sent.flatMap((event) => event.kind === 'item_upsert' ? [event.title] : []);
  assert.deepEqual(titles, [undefined, undefined, 'Update README', undefined]);
  // A blank title is omitted, never sent as an empty string.
  assert.ok(sent.filter((event) => event.kind === 'item_upsert').every((event) => event.title !== ''));
});

test('the 33rd session is refused with the typed retryable capacity code', async () => {
  const harness = setup();
  for (let index = 0; index < 32; index += 1) await openSession(harness, `session-${index}`);
  await openSession(harness, 'session-over');

  const refused = responses(harness).at(-1);
  assert.equal(refused?.t, 'response');
  if (refused?.t !== 'response') return;
  assert.equal(refused.ok, false);
  assert.equal(refused.error?.code, 'capacity_exhausted');
  assert.equal(refused.error?.retryable, true);
});

test('startup events flushed from adapter.bound arrive strictly after session.ready so sequence 1 is never rejected', async () => {
  const harness = setup();
  harness.adapter.onBound = (session) => {
    harness.host.eventSink()(session.sessionId, {
      eventId: `${session.sessionId}:commands-changed:1`,
      bindingGeneration: session.bindingGeneration,
      event: { kind: 'commands_changed', commands: COMMANDS },
    });
  };

  await openSession(harness, 'conversation-seq', 'v2');

  assert.equal(harness.frames[0]?.t, 'response', 'session.ready response must cross transport before buffered startup events');
  assert.equal(harness.frames[1]?.t, 'event', 'buffered startup event must follow session.ready');
  if (harness.frames[1]?.t === 'event') {
    assert.equal(harness.frames[1].envelope.sequence, 1);
  }
});
