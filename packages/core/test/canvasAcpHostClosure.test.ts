/**
 * DRAFT (Pi core closure lane). Authored from source only; never executed by its author.
 *
 * ACP consumers (Copilot, Kimi Code, Grok Build) and Host quarantine, Canvas mode only.
 * Entry points use ONLY existing seams against the unchanged owners: each pack's existing
 * `connectionFactory` option, the existing Canvas request shape (`sessionMode:'canvas_scoped'`
 * plus `mcpToken`), `HarnessHost.flowControlledEventSink()` and the SilentAdapter support
 * fixture. No test imports AcpStartupCleanupError, closeCanvasOwner or exitRequired.
 * RED is claimed only after supervisor finite execution shows an assertion failure; a
 * compiler error, missing module or fixture fault is not RED.
 *
 * Run (supervisor, one finite file):  cd packages/core && npx tsx --test test/canvasAcpHostClosure.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AdapterStartupCleanupError, type HarnessAdapter } from '../src/harness-host/adapter.js';
import { CopilotAdapter } from '../src/harness-host/packs/copilot/index.js';
import { GrokBuildAdapter } from '../src/harness-host/packs/grok_build/index.js';
import { KimiCodeAdapter } from '../src/harness-host/packs/kimi_code/index.js';
import { AntigravityCliAdapter } from '../src/harness-host/packs/antigravity_cli/index.js';
import { canvasRequest, ordinaryRequest, ticks, withCanvasEnvironment } from './canvasChildExitFixture.js';
import { line, setup } from './support/harnessTurnFixture.js';

const never = { timeout: 30_000 };

/** A finite in-memory connection. `uncertain` models an unconfirmed physical child exit. */
function connectionFixture(options: { failStartup?: boolean } = {}) {
  const state = { uncertain: true, opens: 0, clientCloses: 0, processCloses: 0 };
  let callbacks: { onClosed(): void } | undefined;
  const connection = {
    client: {
      newSession: async () => {
        if (options.failStartup) throw new Error('startup refused');
        return { sessionId: 'native-1', configOptions: [] };
      },
      resumeSession: async () => ({ configOptions: [] }),
      prompt: async () => ({ stopReason: 'end_turn' }),
      cancel: async () => undefined,
      setConfigOption: async () => ({ configOptions: [] }),
      close: () => { state.clientCloses += 1; },
    },
    close: async () => {
      state.processCloses += 1;
      if (state.uncertain) throw new Error('the child is still running');
    },
  };
  const connectionFactory = async (_request: unknown, next: { onClosed(): void }) => {
    state.opens += 1;
    callbacks = next;
    return connection;
  };
  return { state, connectionFactory: connectionFactory as never, logicalClose: () => callbacks?.onClosed() };
}

const packs: Array<[string, (f: ReturnType<typeof connectionFixture>) => HarnessAdapter]> = [
  ['Copilot', (f) => new CopilotAdapter({ emit: () => undefined, connectionFactory: f.connectionFactory })],
  ['Kimi Code', (f) => new KimiCodeAdapter({ emit: () => undefined, connectionFactory: f.connectionFactory })],
  ['Grok Build', (f) => new GrokBuildAdapter({ emit: () => undefined, connectionFactory: f.connectionFactory })],
  ['Antigravity', (f) => new AntigravityCliAdapter({ emit: () => undefined, connectionFactory: f.connectionFactory })],
];

for (const [name, build] of packs) {
  test(`${name} Canvas close is not acknowledged while physical close is uncertain; a manual retry reaches the same connection`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = connectionFixture();
      const adapter = build(f);
      const ready = await adapter.create(canvasRequest());
      const settled = await Promise.allSettled([adapter.close(ready.session), adapter.close(ready.session)]);
      assert.deepEqual(settled.map((result) => result.status), ['rejected', 'rejected'],
        'no concurrent close may acknowledge while the physical close is unconfirmed');
      const attemptsAfterFailure = f.state.processCloses;
      f.state.uncertain = false;
      await adapter.close(ready.session); // manual retry: the same owner is still reachable
      assert.ok(f.state.processCloses > attemptsAfterFailure, 'the retry must reach the retained connection');
      assert.equal(f.state.opens, 1);
      const confirmed = f.state.processCloses;
      await adapter.close(ready.session); // confirmed owner: idempotent
      assert.equal(f.state.processCloses, confirmed);
    });
  });

  test(`${name} failed Canvas startup with an uncertain close hands its owner to the Host`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = connectionFixture({ failStartup: true });
      const adapter = build(f);
      let failure: AdapterStartupCleanupError | undefined;
      await assert.rejects(adapter.create(canvasRequest()), (error: unknown) => {
        assert.ok(error instanceof AdapterStartupCleanupError,
          'an uncertain startup cleanup must surface AdapterStartupCleanupError');
        failure = error;
        return true;
      });
      assert.ok(failure);
      await assert.rejects(failure.cleanupAttempt);
      f.state.uncertain = false;
      const before = f.state.processCloses;
      await adapter.close(failure.cleanupSession);
      assert.ok(f.state.processCloses > before, 'a later close reaches the retained startup owner');
    });
  });

  test(`${name} logical connection close keeps the Canvas owner until its physical close is confirmed`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = connectionFixture();
      f.state.uncertain = false;
      const adapter = build(f);
      const ready = await adapter.create(canvasRequest());
      f.logicalClose();
      await adapter.close(ready.session);
      assert.equal(f.state.processCloses, 1, 'close after a logical close must still own the physical close');
    });
  });

  test(`${name} refuses a duplicate Canvas session id before opening another connection`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = connectionFixture();
      f.state.uncertain = false;
      const adapter = build(f);
      const first = await adapter.create(canvasRequest());
      try {
        await assert.rejects(adapter.create(canvasRequest()), { code: 'invalid_request' });
        assert.equal(f.state.opens, 1);
      } finally { await adapter.close(first.session); }
    });
  });

  test(`${name} control: healthy Canvas close closes once and is idempotent`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = connectionFixture();
      f.state.uncertain = false;
      const adapter = build(f);
      const ready = await adapter.create(canvasRequest());
      await adapter.close(ready.session);
      await adapter.close(ready.session);
      assert.equal(f.state.processCloses, 1);
      assert.ok(f.state.clientCloses >= 1);
    });
  });

  test(`${name} ordinary close and SDK EOF retain uncertain owners until physical cleanup succeeds`, never, async () => {
    await withCanvasEnvironment(async () => {
      const f = connectionFixture();
      const adapter = build(f);
      const ready = await adapter.create(ordinaryRequest());
      const owner = Reflect.get(ready.session, 'connection');
      await assert.rejects(adapter.close(ready.session));
      assert.equal(Reflect.get(ready.session, 'connection'), owner);
      assert.equal(Reflect.get(adapter, 'sessions').get(ready.session.sessionId), ready.session);
      f.state.uncertain = false;
      await adapter.close(ready.session);
      assert.equal(f.state.processCloses, 2);
      assert.equal(Reflect.get(ready.session, 'connection'), null);
      assert.equal(Reflect.get(adapter, 'sessions').has(ready.session.sessionId), false);
      await adapter.close(ready.session);
      assert.equal(f.state.processCloses, 2);
      const g = connectionFixture();
      const other = build(g);
      const second = await other.create(ordinaryRequest());
      const eofOwner = Reflect.get(second.session, 'connection');
      g.logicalClose();
      await ticks();
      assert.equal(g.state.processCloses, 1, 'SDK EOF starts bounded physical cleanup');
      assert.equal(Reflect.get(second.session, 'connection'), eofOwner);
      assert.equal(Reflect.get(other, 'sessions').get(second.session.sessionId), second.session);
      g.state.uncertain = false;
      await other.close(second.session);
      assert.equal(g.state.processCloses, 2);
      assert.equal(Reflect.get(second.session, 'connection'), null);
      assert.equal(Reflect.get(other, 'sessions').has(second.session.sessionId), false);
    });
  });
}

type Mode = 'canvas' | 'ordinary';

async function quarantineScenario(mode: Mode) {
  const harness = setup();
  let attempts = 0;
  harness.adapter.close = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('the child is still running');
  };
  const send = (id: string, payload: Record<string, unknown>) => harness.host.handleLine(line({ t: 'request', id, payload }));
  await send('create-a', {
    op: 'session.create', sessionId: 'conversation-1', threadId: 'thread-1', harnessId: 'fake',
    worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
    ...(mode === 'canvas' ? { sessionMode: 'canvas_scoped', mcpToken: 'OwnedCanvasRequestCapability' } : {}),
  });
  // A coalesced emission of a durable-class event is refused by the Host and quarantines the binding.
  harness.host.flowControlledEventSink().emitCoalesced('conversation-1', {
    eventId: 'bad-class', bindingGeneration: 1, event: { kind: 'turn', nativeTurnId: 'n', status: 'completed' },
  });
  await ticks(8);
  const ok = (id: string) => harness.frames.some((frame) => frame.t === 'response' && frame.id === id && frame.ok);
  return { harness, send, ok, attempts: () => attempts };
}

test('Host retains a Canvas binding after a failed quarantine close so session.close reaches the same adapter', never, async () => {
  const s = await quarantineScenario('canvas');
  assert.equal(s.attempts(), 1, 'precondition: quarantine attempted the adapter close once');
  await s.send('close-a', { op: 'session.close', sessionId: 'conversation-1' });
  assert.equal(s.attempts(), 2, 'the retained Canvas owner must receive the manual close');
  assert.equal(s.ok('close-a'), true);
  await s.send('close-b', { op: 'session.close', sessionId: 'conversation-1' });
  assert.equal(s.attempts(), 2, 'a confirmed close is not repeated');
});

test('control: Host denies live actions after a failed quarantine close', never, async () => {
  const s = await quarantineScenario('canvas');
  await s.send('send-a', { op: 'session.send', sessionId: 'conversation-1', execTurnId: 'turn-1', text: 'go' });
  assert.equal(s.ok('send-a'), false);
  await s.send('interrupt-a', { op: 'session.interrupt', sessionId: 'conversation-1' });
  assert.equal(s.ok('interrupt-a'), false);
});

test('control: ordinary quarantine keeps its delete-first behavior', never, async () => {
  const s = await quarantineScenario('ordinary');
  assert.equal(s.attempts(), 1);
  await s.send('close-a', { op: 'session.close', sessionId: 'conversation-1' });
  assert.equal(s.attempts(), 1, 'an ordinary quarantined binding is already gone');
  assert.equal(s.ok('close-a'), true);
});
