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

import { HarnessHost, type HostTransport } from '../src/harness-host/host.js';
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
  authentication: 'native_cli',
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
  readonly sent: string[] = [];
  readonly invoked: Array<{ id: string; argumentText?: string }> = [];
  readonly closed: string[] = [];
  interrupts = 0;
  boundSessions: string[] = [];
  detectCalls = 0;
  failDetect = false;
  failSend: AdapterError | null = null;
  throwOnSend = false;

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
    return {
      session,
      capabilities: CAPABILITIES,
      models: [{ id: 'fake-1', displayName: 'Fake 1', isDefault: true }],
      commands: COMMANDS,
    };
  }

  async create(request: {
    sessionId: string;
    worktreePath: string;
    modelId?: string;
  }): Promise<AdapterSessionReady> {
    return this.ready({
      sessionId: request.sessionId,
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
    return this.ready({
      sessionId: request.sessionId,
      nativeSessionId: request.nativeSessionId,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
    });
  }

  bound(session: AdapterSession): void {
    this.boundSessions.push(session.sessionId);
  }

  async send(_session: AdapterSession, exactText: string): Promise<void> {
    if (this.failSend) throw this.failSend;
    if (this.throwOnSend) throw new Error('/Users/secret/path exploded with token abc123');
    this.sent.push(exactText);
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
}

function setup(): Harness {
  const frames: HarnessHostToHost[] = [];
  const logs: string[] = [];
  const transport: HostTransport = {
    send: (frame) => frames.push(frame),
    log: (message) => logs.push(message),
  };
  const adapter = new FakeAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport,
    now: () => 1_700_000_000_000,
  });
  return { host, adapter, frames, logs };
}

function line(frame: unknown): string {
  return JSON.stringify(frame);
}

async function openSession(harness: Harness, sessionId = 'conversation-1'): Promise<void> {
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
      },
    }),
  );
}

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
      payload: { op: 'session.send', sessionId: 'conversation-1', text: exact },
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
 * The host correlates on request id. A second response would settle whichever
 * later call happened to reuse the id, which is worse than dropping it.
 */
test('a duplicate request id is dropped rather than answered twice', async () => {
  const harness = setup();
  await openSession(harness);
  const duplicate = line({
    t: 'request',
    id: 'send-1',
    payload: { op: 'session.send', sessionId: 'conversation-1', text: 'first' },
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
      payload: { op: 'session.send', sessionId: 'ghost', text: 'hello' },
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
    transport: { send: (frame) => frames.push(frame), log: () => {} },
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
      payload: { op: 'session.send', sessionId: 'conversation-1', text: 'go' },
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
      payload: { op: 'session.send', sessionId: 'conversation-1', text: 'too late' },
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
