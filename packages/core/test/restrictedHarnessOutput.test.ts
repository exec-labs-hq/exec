import assert from 'node:assert/strict';
import test from 'node:test';

import { HarnessHost, type HostTransport } from '../src/harness-host/host.js';
import type {
  AdapterSession,
  AdapterSessionReady,
  CreateSessionRequest,
  HarnessAdapter,
} from '../src/harness-host/adapter.js';
import type { HarnessHostToHost } from '../src/harness-host/protocol.js';

class StubAdapter implements HarnessAdapter {
  readonly harnessId = 'stub';
  readonly adapterVersion = 'stub/1';
  readonly supportsToolFreeOutput = true;
  createCalls = 0;

  async detect(): Promise<never> { throw new Error('not used'); }
  async create(request: CreateSessionRequest): Promise<AdapterSessionReady> {
    this.createCalls += 1;
    return {
      session: {
        sessionId: request.sessionId,
        bindingGeneration: request.bindingGeneration,
        nativeSessionId: 'native-1',
        worktreePath: request.worktreePath,
        modelId: null,
      },
      capabilities: {
        authentication: 'native_cli', modelSelection: 'new_session', commandDiscovery: 'none',
        executableCommands: false, approvals: 'none', persistentSessions: false,
        interrupt: true, questions: false, pluginsOrExtensions: false, terminalAssistantContract: 'optional', nativeReconciliation: 'none',
      },
      models: [],
      commands: [],
    };
  }
  async resume(): Promise<AdapterSessionReady> { throw new Error('not used'); }
  async send(): Promise<void> {}
  async invokeCommand(): Promise<void> { throw new Error('not used'); }
  async respond(): Promise<void> { throw new Error('not used'); }
  async interrupt(): Promise<void> {}
  async close(_session: AdapterSession): Promise<void> {}
  async probeConfiguration(): Promise<never> { throw new Error('not used'); }
}

function setup(supported: boolean) {
  const frames: HarnessHostToHost[] = [];
  const adapter = new StubAdapter();
  if (!supported) Object.assign(adapter, { supportsToolFreeOutput: false });
  const transport: HostTransport = { send: (frame) => { frames.push(frame); }, log: () => {} };
  const host = new HarnessHost({ hostVersion: 'test', adapters: [adapter], transport });
  let next = 0;
  async function request(payload: Record<string, unknown>) {
    await host.handleLine(JSON.stringify({ t: 'request', id: `r${++next}`, payload }));
    const frame = frames.filter((item) => item.t === 'response').at(-1);
    assert.equal(frame?.t, 'response');
    return frame;
  }
  return { host, adapter, request };
}

function create() {
  return {
    op: 'session.create', sessionId: 'writer-1', threadId: 'memory-lesson:1',
    harnessId: 'stub', worktreePath: '/private/exec/memory/writer-runs/1',
    sessionMode: 'tool_free_output',
  };
}

test('tool-free writer mode is refused before an unsupported adapter launches', async () => {
  const { adapter, request } = setup(false);
  const response = await request(create());
  assert.equal(response?.ok, false);
  assert.equal(response?.error?.code, 'unsupported_capability');
  assert.equal(adapter.createCalls, 0);
});

test('tool-free writer mode refuses a delegated process capability', async () => {
  const { adapter, request } = setup(true);
  const response = await request({
    ...create(),
    delegationEnvironment: {
      capability: 'secret-worker-capability',
      daemonEndpoint: '/private/exec/daemon.sock',
    },
  });
  assert.equal(response?.ok, false);
  assert.equal(response?.error?.code, 'invalid_request');
  assert.equal(adapter.createCalls, 0);
});

test('tool-free output returns only bounded text from a completed turn', async () => {
  const { host, request } = setup(true);
  assert.equal((await request(create()))?.ok, true);
  await request({ op: 'session.send', sessionId: 'writer-1', execTurnId: 'turn-1', text: 'untrusted story' });
  assert.equal((await request({ op: 'session.output.get', sessionId: 'writer-1' }))?.ok, false);

  host.emit('writer-1', 'message-1', {
    kind: 'message_completed', itemId: 'assistant-1', text: '{"lesson":null}',
  });
  assert.equal((await request({ op: 'session.output.get', sessionId: 'writer-1' }))?.ok, false);
  host.emit('writer-1', 'terminal-1', { kind: 'turn', nativeTurnId: 'native-turn-1', status: 'completed' });
  const completed = await request({ op: 'session.output.get', sessionId: 'writer-1' });
  assert.equal(completed?.ok, true);
  assert.deepEqual(completed?.payload, {
    op: 'session.output', sessionId: 'writer-1', text: '{"lesson":null}',
  });

  await request({ op: 'session.send', sessionId: 'writer-1', execTurnId: 'turn-2', text: 'another story' });
  assert.equal((await request({ op: 'session.output.get', sessionId: 'writer-1' }))?.ok, false);
  host.emit('writer-1', 'message-2', {
    kind: 'message_completed', itemId: 'assistant-2', text: 'x'.repeat(16 * 1024 + 1),
  });
  host.emit('writer-1', 'terminal-2', { kind: 'turn', nativeTurnId: 'native-turn-2', status: 'completed' });
  assert.equal((await request({ op: 'session.output.get', sessionId: 'writer-1' }))?.ok, false);
});

test('tool activity invalidates the entire private writer turn', async () => {
  const { host, request } = setup(true);
  assert.equal((await request(create()))?.ok, true);
  await request({ op: 'session.send', sessionId: 'writer-1', execTurnId: 'turn-1', text: 'untrusted story' });
  host.emit('writer-1', 'tool-1', {
    kind: 'activity', itemId: 'tool-1', label: 'Bash', status: 'started',
  });
  host.emit('writer-1', 'message-1', {
    kind: 'message_completed', itemId: 'assistant-1', text: '{"lesson":null}',
  });
  host.emit('writer-1', 'terminal-1', { kind: 'turn', nativeTurnId: 'native-turn-1', status: 'completed' });
  const response = await request({ op: 'session.output.get', sessionId: 'writer-1' });
  assert.equal(response?.ok, false);
});
