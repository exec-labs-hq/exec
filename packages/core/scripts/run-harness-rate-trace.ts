import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import type {
  AdapterEventSink,
  FlowControlledAdapterEventSink,
} from '../src/harness-host/adapter.js';
import type {
  ArtifactContentClient,
  ArtifactContentWriter,
} from '../src/harness-host/transcriptV2.js';
import type { ContentFinalizedResult, ContentOpenRequest } from '../src/harness-host/protocol.js';
import { HarnessHost, type HostTransport } from '../src/harness-host/host.js';
import { loadPacks } from '../src/harness-host/registry.js';
import type {
  HarnessEventEnvelope,
  HarnessHostToHost,
  HarnessRequest,
  HarnessResponse,
} from '../src/harness-host/protocol.js';
import { HarnessRateTraceWriter } from '../src/harness-host/rateTrace.js';

const READ_ONLY_WORKLOAD = [
  'Work read-only in this repository.',
  'Run exactly one command that prints the current working directory.',
  'Then reply with that directory and one short sentence confirming the command completed.',
  'Do not edit, create, delete, rename, or format any file.',
].join(' ');

const options = parseArguments(process.argv.slice(2));
const sessionId = `rate-trace-${randomUUID()}`;
const trace = new HarnessRateTraceWriter(options.outputPath, (category) => {
  process.stderr.write(`[rate-trace] ${category}\n`);
});
const responses = new Map<string, (response: HarnessHostToHost) => void>();
let terminalWaiter: ((envelope: HarnessEventEnvelope) => void) | null = null;
let terminalTimer: NodeJS.Timeout | null = null;

/**
 * Physical rate calibration needs the byte flow, not a second copy of Rust's
 * artifact store. This bounded sink exercises adapter streaming and returns
 * only byte counts, while production still grants and finalizes real files.
 */
class TraceArtifactContentClient implements ArtifactContentClient {
  async open(request: Omit<ContentOpenRequest, 'op'>): Promise<ArtifactContentWriter> {
    let byteCount = 0;
    let settled = false;
    const finalized = (complete: boolean): ContentFinalizedResult => ({
      op: 'content.finalized',
      sessionId: request.sessionId,
      artifactStreamKey: request.artifactStreamKey,
      byteCount,
      complete,
    });
    return {
      async write(chunk) {
        if (settled) throw new Error('trace content writer is closed');
        if (byteCount + chunk.byteLength > request.maximumBytes) {
          throw new Error('trace content exceeds its declared bound');
        }
        byteCount += chunk.byteLength;
      },
      async close() {
        if (settled) throw new Error('trace content writer is closed');
        settled = true;
        return finalized(true);
      },
      async abort() {
        if (settled) throw new Error('trace content writer is closed');
        settled = true;
        return finalized(false);
      },
    };
  }
}

const transport: HostTransport = {
  send(frame) {
    if (frame.t === 'response') responses.get(frame.id)?.(frame);
    if (frame.t === 'event'
      && frame.envelope.sessionId === sessionId
      && frame.envelope.event.kind === 'turn'
      && frame.envelope.event.status !== 'started') {
      terminalWaiter?.(frame.envelope);
      terminalWaiter = null;
      if (terminalTimer) clearTimeout(terminalTimer);
      terminalTimer = null;
    }
  },
  log(message) {
    process.stderr.write(`[rate-trace] ${message}\n`);
  },
};

const sinkHolder: { emit: AdapterEventSink } = { emit: () => undefined };
const v2SinkHolder: { emit: FlowControlledAdapterEventSink } = {
  emit: {
    emitDurable: () => Promise.reject(new Error('host is not initialized')),
    emitCoalesced: () => undefined,
    tryEmitTransient: () => false,
  },
};
const traceContent = new TraceArtifactContentClient();
let host: HarnessHost | null = null;

try {
  const { adapters, unknown } = loadPacks(
    (owner, event) => sinkHolder.emit(owner, event),
    undefined,
    options.harnessId,
    {
      executablePaths: options.executablePath
        ? { [options.harnessId]: options.executablePath }
        : {},
    },
    {
      emitDurable: (owner, event) => v2SinkHolder.emit.emitDurable(owner, event),
      emitCoalesced: (owner, event) => v2SinkHolder.emit.emitCoalesced(owner, event),
      tryEmitTransient: (owner, event) => v2SinkHolder.emit.tryEmitTransient(owner, event),
    },
    traceContent,
  );
  if (unknown.length > 0 || adapters.length !== 1) throw new Error('unknown harness id');
  const adapter = adapters[0]!;
  const inventory = await adapter.detect({});
  if (inventory.readiness !== 'ready') {
    throw new Error(`${inventory.displayName} is not ready: ${inventory.readiness}`);
  }
  host = new HarnessHost({
    hostVersion: 'harness-rate-trace/1',
    adapters,
    transport,
    rateTrace: trace,
  });
  sinkHolder.emit = host.eventSink();
  v2SinkHolder.emit = host.flowControlledEventSink();
  await request({
    op: 'session.create',
    sessionId,
    threadId: `rate-thread-${randomUUID()}`,
    harnessId: options.harnessId,
    worktreePath: options.worktreePath,
    transcriptProtocol: 'v2',
  });
  trace.record({
    harnessId: options.harnessId,
    deliveryClass: 'transient',
    semanticEventKind: 'trace.start',
    encodedBytes: 1,
  });
  const deadline = Date.now() + options.durationSeconds * 1_000;
  let turns = 0;
  while (Date.now() < deadline) {
    const terminal = new Promise<HarnessEventEnvelope>((resolveTerminal, reject) => {
      terminalWaiter = resolveTerminal;
      terminalTimer = setTimeout(() => {
        terminalWaiter = null;
        terminalTimer = null;
        reject(new Error('physical harness turn timed out'));
      }, options.turnTimeoutSeconds * 1_000);
      terminalTimer.unref();
    });
    await request({
      op: 'session.send',
      sessionId,
      execTurnId: `rate-turn-${randomUUID()}`,
      text: READ_ONLY_WORKLOAD,
    });
    await terminal;
    turns += 1;
    process.stderr.write(`[rate-trace] completed turn ${turns}\n`);
  }
  // Callback-based harnesses may publish final usage or refreshed catalogs just
  // after settlement. Let those accepted post-settlement updates drain before
  // closing the native session, matching the desktop's long-lived behavior.
  await new Promise((resolveDrain) => setTimeout(resolveDrain, 500));
  trace.record({
    harnessId: options.harnessId,
    deliveryClass: 'transient',
    semanticEventKind: 'trace.end',
    encodedBytes: 1,
  });
  process.stderr.write(`[rate-trace] completed ${turns} physical turn(s) for ${options.harnessId}\n`);
} finally {
  if (terminalTimer) clearTimeout(terminalTimer);
  if (host) {
    await request({ op: 'session.close', sessionId }).catch(() => undefined);
    await host.shutdown();
  }
  trace.close();
}

async function request(payload: HarnessRequest): Promise<HarnessResponse> {
  if (!host) throw new Error('host is not initialized');
  const id = randomUUID();
  const response = new Promise<HarnessHostToHost>((resolveResponse) => responses.set(id, resolveResponse));
  await host.handleLine(JSON.stringify({ t: 'request', id, payload }));
  const frame = await response;
  responses.delete(id);
  if (frame.t !== 'response' || !frame.ok || !frame.payload) {
    throw new Error(frame.t === 'response' ? frame.error?.message ?? 'request failed' : 'unexpected frame');
  }
  return frame.payload;
}

function parseArguments(argumentsList: string[]): {
  harnessId: string;
  worktreePath: string;
  outputPath: string;
  executablePath?: string;
  durationSeconds: number;
  turnTimeoutSeconds: number;
} {
  const values = new Map<string, string>();
  for (let index = 0; index < argumentsList.length; index += 2) {
    const key = argumentsList[index];
    const value = argumentsList[index + 1];
    if (!key?.startsWith('--') || !value) throw new Error('arguments must be --name value pairs');
    values.set(key.slice(2), value);
  }
  const harnessId = values.get('harness');
  const worktree = values.get('worktree');
  const output = values.get('output');
  if (!harnessId || !worktree || !output) {
    throw new Error('required: --harness ID --worktree PATH --output PATH');
  }
  return {
    harnessId,
    worktreePath: resolve(worktree),
    outputPath: resolve(output),
    ...(values.get('executable') ? { executablePath: resolve(values.get('executable')!) } : {}),
    durationSeconds: boundedInteger(values.get('duration-seconds') ?? '1200', 1, 86_400),
    turnTimeoutSeconds: boundedInteger(values.get('turn-timeout-seconds') ?? '600', 1, 3_600),
  };
}

function boundedInteger(raw: string, minimum: number, maximum: number): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error('invalid numeric argument');
  return value;
}
