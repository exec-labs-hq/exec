import type {
  AdapterSession,
  AdapterSessionReady,
  HarnessAdapter,
} from '../../src/harness-host/adapter.js';
import { HarnessHost, type HostTransport } from '../../src/harness-host/host.js';
import type {
  HarnessCapabilities,
  HarnessEvent,
  HarnessHostToHost,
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

/** A silent adapter keeps Host terminal ownership deterministic in tests. */
export class SilentAdapter implements HarnessAdapter {
  readonly harnessId = 'fake';
  readonly adapterVersion = 'fake/1.0.0';
  readonly closed: string[] = [];

  async detect(): Promise<HarnessInventoryItem> {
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
    return { session, capabilities: CAPABILITIES, models: [], commands: [] };
  }

  async create(request: { sessionId: string; worktreePath: string; modelId?: string }): Promise<AdapterSessionReady> {
    return this.ready({
      bindingGeneration: 1, sessionId: request.sessionId,
      nativeSessionId: `native-${request.sessionId}`,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
    });
  }

  async resume(request: { sessionId: string; worktreePath: string; nativeSessionId: string; modelId?: string }): Promise<AdapterSessionReady> {
    return this.ready({
      bindingGeneration: 1, sessionId: request.sessionId,
      nativeSessionId: request.nativeSessionId,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
    });
  }

  async send(): Promise<void> {}
  async invokeCommand(): Promise<void> {}
  async respond(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async close(session: AdapterSession): Promise<void> {
    this.closed.push(session.sessionId);
  }

  async probeConfiguration(targetId: string) {
    return { id: targetId, title: 'Fake target', kind: 'sign_in' as const, satisfied: true };
  }
}

export interface Harness {
  host: HarnessHost;
  adapter: SilentAdapter;
  frames: HarnessHostToHost[];
}

export function setup(): Harness {
  const frames: HarnessHostToHost[] = [];
  const transport: HostTransport = {
    send: (frame) => { frames.push(frame); },
    log: () => {},
  };
  const adapter = new SilentAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    transport,
    now: () => 1_700_000_000_000,
  });
  return { host, adapter, frames };
}

export function line(frame: unknown): string {
  return JSON.stringify(frame);
}

export async function openSession(harness: Harness, sessionId = 'conversation-1'): Promise<void> {
  await harness.host.handleLine(line({
    t: 'request',
    id: `create-${sessionId}`,
    payload: {
      op: 'session.create',
      sessionId,
      threadId: 'thread-1',
      harnessId: 'fake',
      worktreePath: '/Users/example/exec/worktrees/repo/wt-1',
    },
  }));
}

export async function send(harness: Harness, execTurnId = 'turn-1', sessionId = 'conversation-1'): Promise<void> {
  await harness.host.handleLine(line({
    t: 'request',
    id: `send-${execTurnId}`,
    payload: { op: 'session.send', sessionId, execTurnId, text: 'go' },
  }));
}

export async function close(harness: Harness, sessionId = 'conversation-1'): Promise<void> {
  await harness.host.handleLine(line({
    t: 'request', id: `close-${sessionId}`, payload: { op: 'session.close', sessionId },
  }));
}

export async function interrupt(harness: Harness, sessionId = 'conversation-1'): Promise<void> {
  await harness.host.handleLine(line({
    t: 'request', id: `interrupt-${sessionId}`, payload: { op: 'session.interrupt', sessionId },
  }));
}

export function turnEvents(harness: Harness): Array<{ event: Extract<HarnessEvent, { kind: 'turn' }>; execTurnId?: string }> {
  const out: Array<{ event: Extract<HarnessEvent, { kind: 'turn' }>; execTurnId?: string }> = [];
  for (const frame of harness.frames) {
    if (frame.t === 'event' && frame.envelope.event.kind === 'turn') {
      out.push({
        event: frame.envelope.event,
        ...(frame.envelope.execTurnId ? { execTurnId: frame.envelope.execTurnId } : {}),
      });
    }
  }
  return out;
}
