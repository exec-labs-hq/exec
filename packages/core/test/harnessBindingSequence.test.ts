/**
 * Reproduction for "This conversation needs to reconnect."
 *
 * The Rust bridge forgets a session's sequence counter whenever it observes a
 * higher binding generation, so the first event of a new binding must be
 * sequence 1. A real resume has no live Host attachment. It raises the binding
 * generation but must reset the outbound counter, or the next event arrives
 * ahead of what the guard expects and the conversation is quarantined.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { HarnessHost, type HostTransport } from '../src/harness-host/host.js';
import {
  type AdapterSession,
  type AdapterSessionReady,
  type HarnessAdapter,
} from '../src/harness-host/adapter.js';
import type {
  HarnessCapabilities,
  HarnessHostToHost,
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
  terminalAssistantContract: 'required',
  nativeReconciliation: 'full',
};

class MinimalAdapter implements HarnessAdapter {
  readonly harnessId = 'fake';
  readonly adapterVersion = 'fake/1.0.0';

  async detect(): Promise<never> {
    throw new Error('not used');
  }

  private ready(sessionId: string): AdapterSessionReady {
    const session: AdapterSession = {
      sessionId,
      nativeSessionId: `native-${sessionId}`,
      worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
      modelId: 'fake-model',
      bindingGeneration: 1,
      transcriptProtocol: 'v1',
    };
    return { session, capabilities: CAPABILITIES, commands: [], models: [] };
  }

  async create(request: { sessionId: string }): Promise<AdapterSessionReady> {
    return this.ready(request.sessionId);
  }

  async resume(request: { sessionId: string }): Promise<AdapterSessionReady> {
    return this.ready(request.sessionId);
  }

  async send(): Promise<void> {}
  async invokeCommand(): Promise<void> {}
  async respond(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async close(): Promise<void> {}
  async probeConfiguration(): Promise<never> { throw new Error('not used'); }
}

function build() {
  const frames: HarnessHostToHost[] = [];
  const forgotten: string[] = [];
  const transport: HostTransport = {
    send: (frame) => { frames.push(frame); },
    log: () => undefined,
    forgetSession: (sessionId) => forgotten.push(sessionId),
  };
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [new MinimalAdapter()],
    transport,
    now: () => 1_700_000_000_000,
  });
  return { host, frames, forgotten };
}

function sequences(frames: HarnessHostToHost[]): number[] {
  return frames.flatMap((frame) => (frame.t === 'event' ? [frame.envelope.sequence] : []));
}

test('a resumed binding restarts its event sequence at one', async () => {
  const { host, frames, forgotten } = build();

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'create-1',
    payload: {
      op: 'session.create',
      sessionId: 'conversation-1',
      threadId: 'thread-1',
      harnessId: 'fake',
      worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
    },
  }));
  host.emit('conversation-1', 'a1', { kind: 'phase_changed', phase: 'working' });
  assert.deepEqual(sequences(frames), [1], 'first binding starts at one');

  // A duplicate resume while this binding is live must reuse it. This explicit
  // close models the only path where a later resume is native work: the Host no
  // longer owns an attachment but retains its generation history.
  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'close-1',
    payload: { op: 'session.close', sessionId: 'conversation-1' },
  }));
  const forgottenBeforeResume = forgotten.length;

  await host.handleLine(JSON.stringify({
    t: 'request',
    id: 'resume-1',
    payload: {
      op: 'session.resume',
      sessionId: 'conversation-1',
      threadId: 'thread-1',
      harnessId: 'fake',
      nativeSessionId: 'native-conversation-1',
      worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
    },
  }));

  const resumed = frames.find(
    (frame) => frame.t === 'response' && frame.id === 'resume-1',
  );
  assert.ok(resumed?.t === 'response' && resumed.ok, 'resume must succeed');
  const generation = resumed.t === 'response'
    && resumed.payload?.op === 'session.ready'
    ? resumed.payload.binding.bindingGeneration
    : 0;
  assert.equal(generation, 2, 'resume raises the binding generation');

  assert.deepEqual(
    forgotten.slice(forgottenBeforeResume),
    ['conversation-1'],
    'raising the binding generation must reset the outbound sequence counter, '
      + 'because the Rust guard forgets the session and expects sequence one',
  );

  host.emit('conversation-1', 'a2', { kind: 'phase_changed', phase: 'idle' });
  assert.deepEqual(
    sequences(frames),
    [1, 1],
    'the first event of the resumed binding must be sequence one',
  );
});
