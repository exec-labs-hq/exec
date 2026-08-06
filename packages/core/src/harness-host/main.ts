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
import { HarnessHost, type HostTransport } from './host.js';
import { HARNESS_PACKS_ENV, loadPacks, type HarnessHostLaunchOptions } from './registry.js';
import type { AdapterEventSink } from './adapter.js';
import type { HarnessHostToHost } from './protocol.js';

/** Build identity reported in `ready`, for support and compatibility pinning. */
const HOST_VERSION = 'harness-host/0.1.0';

const transport: HostTransport = {
  send(frame: HarnessHostToHost) {
    process.stdout.write(`${encodeFrame(frame)}\n`);
  },
  log(message: string) {
    process.stderr.write(`[harness-host] ${message}\n`);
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
const { adapters, unknown } = loadPacks(
  (sessionId, event) => sink.emit(sessionId, event),
  undefined,
  undefined,
  readLaunchOptions(),
);
const host = new HarnessHost({ hostVersion: HOST_VERSION, adapters, transport });
sink.emit = host.eventSink();

for (const id of unknown) {
  // A typo in the gate would otherwise present as "that agent is not installed",
  // sending someone to debug a vendor install instead of an env var.
  transport.log(`${HARNESS_PACKS_ENV} names an unknown pack: ${id}`);
}
transport.log(`loaded ${adapters.length} pack(s): ${adapters.map((a) => a.harnessId).join(', ') || 'none'}`);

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
          harnessId.length > 0 && harnessId.length <= 128 &&
          typeof executablePath === 'string' && executablePath.length > 0 && executablePath.length <= 4_096,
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

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  void host.handleLine(line)
    .catch((error: unknown) => {
      // handleLine is already defensive; this is the last resort so one bad line
      // can never make the host stop accepting unrelated conversations.
      transport.log(`unhandled routing failure: ${String(error)}`);
    });
});

/**
 * The host closing our stdin means Exec is gone. Close every native session
 * rather than leaving vendor processes behind.
 */
lines.on('close', () => {
  void host.shutdown()
    .finally(() => {
      process.exit(0);
    });
});

// A broken stdout means the host is gone; there is nothing left to report to.
process.stdout.on('error', () => {
  process.exit(0);
});
