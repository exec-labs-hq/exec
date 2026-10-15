import assert from 'node:assert/strict';
import type { CreateSessionRequest, HarnessAdapter, AdapterSessionReady } from '../src/harness-host/adapter.js';
import { AdapterError, AdapterStartupCleanupError } from '../src/harness-host/adapter.js';
import { HarnessHost } from '../src/harness-host/host.js';
import { encodeFrame } from '../src/harness-host/codec.js';
import type { HarnessCapabilities, HarnessHostToHost, HarnessRequest } from '../src/harness-host/protocol.js';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

const capabilities: HarnessCapabilities = {
  authentication: 'native_cli', modelSelection: 'none', commandDiscovery: 'none',
  executableCommands: false, approvals: 'none', persistentSessions: true,
  interrupt: true, questions: false, pluginsOrExtensions: false,
  terminalAssistantContract: 'optional', nativeReconciliation: 'none',
};

export function fixture() {
  const gate = deferred<void>();
  const entered = deferred<void>();
  const frames: HarnessHostToHost[] = [];
  const calls: string[] = [], closed: string[] = [], bound: string[] = [];
  let held = true;
  let closeFailures = 0;
  let sequence = 0;
  let cleanupFailureOnStart = false;
  const cleanupErrors: AdapterStartupCleanupError[] = [];
  let onBound: ((sessionId: string) => void) | undefined;
  const open = async (request: CreateSessionRequest): Promise<AdapterSessionReady> => {
    calls.push(request.sessionId);
    entered.resolve();
    if (held) await gate.promise;
    const ready: AdapterSessionReady = {
      session: {
        sessionId: request.sessionId, bindingGeneration: request.bindingGeneration,
        nativeSessionId: `native-${request.sessionId}`, worktreePath: request.worktreePath,
        modelId: null,
      },
      capabilities, commands: [], models: [],
    };
    if (cleanupFailureOnStart) {
      cleanupFailureOnStart = false;
      const cleanupAttempt = adapter.close(ready.session);
      try { await cleanupAttempt; }
      catch {
        const error = new AdapterStartupCleanupError('Fixture startup cleanup remains owned.', ready.session, cleanupAttempt);
        cleanupErrors.push(error);
        throw error;
      }
      throw new AdapterError('native_protocol_error', 'Fixture startup failed.', true);
    }
    return ready;
  };
  const adapter: HarnessAdapter = {
    harnessId: 'fake', adapterVersion: 'fake/1',
    detect: async () => ({
      harnessId: 'fake', displayName: 'Fake', tier: 'A', detected: true,
      readiness: 'ready', adapterVersion: 'fake/1', capabilities, configuration: [], models: [],
    }),
    create: open, resume: open,
    bound: session => { bound.push(session.sessionId); onBound?.(session.sessionId); },
    send: async () => {}, invokeCommand: async () => {}, respond: async () => {}, interrupt: async () => {},
    close: async session => {
      closed.push(session.sessionId);
      if (closeFailures-- > 0) throw new AdapterError('internal_error', 'Fake close failed.', true);
    },
    probeConfiguration: async targetId => ({ id: targetId, title: 'Fake', kind: 'sign_in', satisfied: true }),
  };
  const host = new HarnessHost({
    hostVersion: 'test', adapters: [adapter],
    transport: { send: frame => { frames.push(frame); }, log: () => {} },
  });
  const request = (payload: HarnessRequest) => {
    const id = `r${++sequence}`;
    return { id, done: host.handleLine(encodeFrame({ t: 'request', id, payload })) };
  };
  return {
    host, frames, calls, closed, bound, cleanupErrors, entered: entered.promise, request,
    release: () => { held = false; gate.resolve(); },
    refuseClose: (count = 1) => { closeFailures = count; },
    failStartupCleanup: () => { cleanupFailureOnStart = true; closeFailures = 1; },
    whenBound: (callback: (sessionId: string) => void) => { onBound = callback; },
    create: (sessionId: string) => request({ op: 'session.create', sessionId, harnessId: 'fake', threadId: 'thread', worktreePath: '/test' }),
    resume: (sessionId: string) => request({ op: 'session.resume', sessionId, nativeSessionId: `native-${sessionId}`, harnessId: 'fake', threadId: 'thread', worktreePath: '/test' }),
    close: (sessionId: string) => request({ op: 'session.close', sessionId }),
  };
}

export function response(frames: HarnessHostToHost[], id: string) {
  const frame = frames.find(item => item.t === 'response' && item.id === id);
  assert.ok(frame?.t === 'response', `missing response ${id}`);
  return frame;
}

export async function bounded(operation: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Owning fixture did not settle')), 1_000);
    })]);
  } finally { clearTimeout(timer); }
}
