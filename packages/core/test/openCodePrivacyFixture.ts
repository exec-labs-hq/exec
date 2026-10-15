import type { AdapterEvent } from '../src/harness-host/adapter.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import type { OpenCodeConnection } from '../src/harness-host/transport/opencode.js';

export function privacyFixture(failure: Error, failStartup = false) {
  const events: AdapterEvent[] = [];
  let onEvent!: (event: unknown) => void | Promise<void>;
  let failStream!: (error: unknown) => void;
  let closed!: () => void;
  const closedPromise = new Promise<void>(resolve => { closed = resolve; });
  const connection: OpenCodeConnection = {
    health: async () => ({ healthy: true }),
    createSession: async () => { if (failStartup) throw failure; return { id: 'owned-native' }; },
    getSession: async id => ({ id }), deleteSession: async () => {}, listMessages: async () => [],
    listCommands: async () => [], listModels: async () => ({ providers: [], defaultModels: {} }),
    attachMcp: async () => {}, prompt: async () => { throw failure; }, command: async () => {},
    abort: async () => { throw failure; }, respondPermission: async () => {},
    events: async (signal, callback) => new Promise<void>((resolve, reject) => {
      onEvent = callback;
      failStream = reject;
      signal.addEventListener('abort', () => resolve(), { once: true });
    }),
    close: async () => { closed(); },
  };
  const adapter = new OpenCodeAdapter({ emit: (_id, event) => { events.push(event); },
    connectionFactory: async () => connection });
  return { adapter, events, closed: closedPromise,
    notify: async (type: string) => { await onEvent({ type, properties: {} }); },
    stopStream: () => failStream(failure) };
}
