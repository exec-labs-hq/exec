/**
 * Harness Host process entry point.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T3).
 *
 * One desktop starts one of these. It is a thin, deliberately boring shell around
 * {@link HarnessHost}: read NDJSON from stdin, write NDJSON to stdout, put every
 * diagnostic on stderr. All routing logic lives in `host.ts`, which is why the
 * behavior can be tested without a process.
 *
 * ```text
 *   stdin  --NDJSON-->  HarnessHost  --adapter-->  native harness
 *   stdout <--NDJSON--  HarnessHost  <--events---  native harness
 *   stderr <--text----  diagnostics only, never protocol
 * ```
 *
 * Rules this file exists to keep:
 *
 * - **stdout carries protocol only.** A stray `console.log` here corrupts the
 *   stream, so nothing in this process may write to stdout except `send`.
 * - **No detached children.** Rust owns the process group. Adapters inherit it.
 * - **Requests are isolated by the host.** Unrelated conversations proceed
 *   independently while each native session keeps its own ordering.
 */

import { createInterface } from 'node:readline';

import { encodeFrame } from './codec.js';
import { HostContentClient } from './contentClient.js';
import { HarnessHost, type HostTransport } from './host.js';
import {
  HarnessOutboundArbiter,
  isProtocolPipe,
  type WritableProtocolStream,
} from './outboundArbiter.js';
import { loadPacks, type HarnessHostLaunchOptions } from './registry.js';
import type { AdapterEventSink, FlowControlledAdapterEventSink } from './adapter.js';
import type { HarnessHostToHost } from './protocol.js';
import { HARNESS_RATE_TRACE_PATH_ENV, HarnessRateTraceWriter } from './rateTrace.js';
import { HARNESS_TURN_WATCHDOG_TICK_MS } from './deadlines.js';
import { configureProcessDiagnostics, DiagnosticRecorder } from '../diagnostics/recorder.js';
import { closeProcessLogger, createProcessLogger } from '../logging/index.js';
import { createProcessMetrics } from '../metrics/index.js';

/** Build identity reported in `ready`, for support and compatibility pinning. */
const HOST_VERSION = 'harness-host/0.1.0';

const log = createProcessLogger('harness-host');
const metrics = createProcessMetrics('harness-host');
if (!isProtocolPipe(process.stdout)) {
  log.error('harness host requires pipe stdout', { code: 'stdout_not_pipe' });
  await closeProcessLogger();
  process.exit(78);
}

const diagnostics = DiagnosticRecorder.fromEnvironment('exec.harness-host', 'core');
configureProcessDiagnostics(diagnostics);
log.info('harness host starting', { version: HOST_VERSION, pid: process.pid });

const outbound = new HarnessOutboundArbiter(process.stdout as WritableProtocolStream);
const content = new HostContentClient((line) => outbound.sendControl(line));

const transport: HostTransport = {
  send(frame: HarnessHostToHost, priority = 'ordinary') {
    return outbound.sendControl(encodeFrame(frame), priority);
  },
  sendEvent(deliveryClass, sessionId, coalescedKey, createLine) {
    switch (deliveryClass) {
      case 'durable':
        if (sessionId === null)
          return Promise.reject(new Error('durable event requires a session'));
        return outbound.sendDurable(sessionId, createLine).then(() => true);
      case 'coalesced':
        if (coalescedKey === null)
          return Promise.reject(new Error('coalesced event requires a key'));
        outbound.setCoalesced(sessionId, coalescedKey, createLine);
        return Promise.resolve(true);
      case 'transient':
        return Promise.resolve(outbound.trySendTransient(sessionId, createLine));
    }
  },
  trySendTransient(sessionId, createLine) {
    return outbound.trySendTransient(sessionId, createLine);
  },
  whenIdle() {
    return outbound.whenIdle();
  },
  forgetSession(sessionId) {
    outbound.forgetSession(sessionId);
  },
  log(message: string) {
    log.info(message);
  },
};

/**
 * Packs and the host are mutually dependent at construction time: an adapter needs
 * somewhere to publish events, and the host needs the adapters to route requests.
 *
 * The cycle is broken with one explicit indirection rather than a partially
 * constructed host. The host owns event sequencing, so an adapter must never
 * number its own events; forwarding through this sink is what guarantees that.
 */
const sink: { emit: AdapterEventSink } = {
  emit: () => {
    // Unreachable: no adapter can produce an event before the host exists,
    // because nothing has asked one to open a session yet.
    transport.log('dropped an event emitted before the host was ready');
  },
};
const v2Sink: { emit: FlowControlledAdapterEventSink } = {
  emit: {
    emitDurable: () => Promise.reject(new Error('host is not ready')),
    emitCoalesced: () => undefined,
    tryEmitTransient: () => false,
  },
};
const { adapters, installationUrls, unknown } = loadPacks(
  (sessionId, event) => sink.emit(sessionId, event),
  undefined,
  undefined,
  readLaunchOptions(),
  {
    emitDurable: (sessionId, event) => v2Sink.emit.emitDurable(sessionId, event),
    emitCoalesced: (sessionId, event) => v2Sink.emit.emitCoalesced(sessionId, event),
    tryEmitTransient: (sessionId, event) => v2Sink.emit.tryEmitTransient(sessionId, event),
  },
  content,
);
const rateTrace = createRateTrace();
const host = new HarnessHost({
  hostVersion: HOST_VERSION,
  adapters,
  installationUrls,
  transport,
  rateTrace,
  sessionOperationRecorder: diagnostics,
});
sink.emit = host.eventSink();
v2Sink.emit = host.flowControlledEventSink();

// One host-level timer supervises all turns. It is unref'd so it cannot keep a
// stopped Harness Host process alive after stdin closes.
const turnWatchdog = setInterval(() => {
  host.sweepTurnWatchdog();
}, HARNESS_TURN_WATCHDOG_TICK_MS);
turnWatchdog.unref();

for (const id of unknown) {
  // A typo in the gate would otherwise present as "that agent is not installed",
  // sending someone to debug a vendor install instead of an env var.
  void id;
  transport.log('harness pack gate names an unknown pack');
}
transport.log('harness packs loaded');

/** Read only the bounded, Rust-produced executable map. Invalid input is ignored. */
function readLaunchOptions(): HarnessHostLaunchOptions {
  const raw = process.env.EXEC_HARNESS_EXECUTABLES_JSON;
  if (!raw || raw.length > 16 * 1024) return { executablePaths: {} };
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { executablePaths: {} };
    }
    const executablePaths = Object.fromEntries(
      Object.entries(value).filter(
        ([harnessId, executablePath]) =>
          harnessId.length > 0 &&
          harnessId.length <= 128 &&
          typeof executablePath === 'string' &&
          executablePath.length > 0 &&
          executablePath.length <= 4_096,
      ),
    );
    const claudeApiKey = process.env.EXEC_HARNESS_CLAUDE_API_KEY;
    return {
      executablePaths,
      ...(claudeApiKey && claudeApiKey.length <= 16 * 1024 ? { claudeApiKey } : {}),
    };
  } catch {
    return { executablePaths: {} };
  }
}

function createRateTrace(): HarnessRateTraceWriter | undefined {
  const path = process.env[HARNESS_RATE_TRACE_PATH_ENV];
  if (!path) return undefined;
  try {
    return new HarnessRateTraceWriter(path, (category) => transport.log(category));
  } catch {
    transport.log('rate trace could not start');
    return undefined;
  }
}

const lines = createInterface({ input: process.stdin });
const MAX_INBOUND_REQUESTS = 64;

void consumeInput().catch((error: unknown) => {
  log.error('input processing stopped', { error });
  process.exitCode = 1;
}).finally(async () => {
  clearInterval(turnWatchdog);
  await host.shutdown();
  metrics.flush();
  outbound.close('host_closing');
  await content.close();
  rateTrace?.close();
  log.info('harness host stopped');
  await diagnostics.close();
  await closeProcessLogger();
});

/** Keep inbound concurrency finite while preserving the reserved urgent lane. */
async function consumeInput(): Promise<void> {
  const active = new Set<Promise<void>>();
  for await (const line of lines) {
    if (content.acceptLine(line)) continue;
    if (active.size >= MAX_INBOUND_REQUESTS) {
      lines.pause();
      try {
        await Promise.race(active);
      } finally {
        lines.resume();
      }
    }
    const task = host.handleLine(line).catch((error: unknown) => {
      log.error('unhandled routing failure', { error });
    });
    active.add(task);
    void task.finally(() => active.delete(task));
  }
  await Promise.all(active);
}

// A broken stdout means the host is gone; there is nothing left to report to.
process.stdout.on('error', () => {
  log.warn('protocol stdout closed; host is exiting');
  metrics.flush();
  outbound.close('transport_closed');
  void content.close().finally(() => void closeProcessLogger().finally(() => process.exit(1)));
});
