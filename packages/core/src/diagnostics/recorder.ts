/**
 * Bounded, local diagnostic event recorder for Node-owned Exec processes.
 *
 * The canonical event schema remains in contract.ts. This module supplies the
 * narrow process lifecycle constructors that the Harness Host needs, keeping
 * prompts, commands, environment values, and arbitrary attribute maps out of
 * the persistence boundary.
 */

import { randomUUID } from 'node:crypto';
import { appendFile, chmod, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { homedir, platform, release } from 'node:os';
import { join } from 'node:path';

import type {
  ChildExitedEvent,
  ChildRestartedEvent,
  ChildStartedEvent,
  DiagnosticBase,
  DiagnosticBuild,
  DiagnosticEventSchema,
  DiagnosticResource,
  DiagnosticSeverity,
  HarnessSessionOperationEvent,
  RecorderLifecycleEvent,
} from './contract.js';

const QUEUE_CAPACITY = 256;
const SEGMENT_MAX_BYTES = 1 << 20;
const RETENTION_BYTES = 32 << 20;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const STDERR_LINE_COUNT = 64;
const STDERR_LINE_BYTES = 512;

export interface DiagnosticRecorderOptions {
  readonly directory?: string;
  readonly serviceName: string;
  readonly runtime: DiagnosticResource['runtime'];
  readonly build?: Partial<DiagnosticBuild>;
  readonly level?: DiagnosticSeverity;
  readonly now?: () => number;
}

export interface ChildExitInput {
  readonly childName: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stderrTail: readonly string[];
}

export interface ChildLifecycleRecorder {
  childStarted(childName: string, pid: number, generation?: number): void;
  childRestarted(childName: string, generation: number, restartCount: number, reasonCode: string): void;
  childExited(input: ChildExitInput): void;
}

export interface HarnessSessionOperationInput {
  readonly operation: 'session.create' | 'session.resume';
  readonly outcomeCode: HarnessSessionOperationEvent['attributes']['outcome_code'];
  readonly requestId: string;
  readonly durationMs: number;
}

export interface HarnessSessionOperationRecorder {
  sessionOperation(input: HarnessSessionOperationInput): void;
}

interface Segment {
  readonly path: string;
  bytes: number;
}

/**
 * A cheap, redacted in-memory tail. It is persisted only with an abnormal
 * child.exit event, which retains unknown fatal diagnostics without creating a
 * steady-state raw stderr log.
 */
export class StderrTail {
  private readonly lines: string[] = [];

  constructor(private readonly workspaceRoot?: string) {}

  push(line: string): void {
    if (this.lines.length === STDERR_LINE_COUNT) this.lines.shift();
    this.lines.push(redactDiagnosticText(line, this.workspaceRoot));
  }

  snapshot(): readonly string[] {
    return [...this.lines];
  }
}

/**
 * One serial writer owns all Node diagnostic filesystem work. Callers only
 * allocate a small typed event and attempt a bounded queue handoff.
 */
export class DiagnosticRecorder implements ChildLifecycleRecorder, HarnessSessionOperationRecorder {
  private readonly startedAtMs: number;
  private readonly startedAtMonotonic = process.hrtime.bigint();
  private readonly now: () => number;
  private readonly build: DiagnosticBuild;
  private readonly resource: DiagnosticResource;
  private readonly minimumLevel: number;
  private readonly queue: DiagnosticEventSchema[] = [];
  private sequence = 0;
  private dropped = 0;
  private flushTask: Promise<void> | undefined;
  private closed = false;
  private segment: Segment | undefined;
  private directoryPrepared = false;

  constructor(private readonly options: DiagnosticRecorderOptions) {
    this.now = options.now ?? Date.now;
    this.startedAtMs = this.now();
    this.build = {
      app_version: options.build?.app_version ?? process.env.EXEC_APP_VERSION ?? 'unknown',
      commit_sha: options.build?.commit_sha ?? process.env.EXEC_BUILD_COMMIT ?? 'unknown',
      channel: options.build?.channel ?? buildChannel(),
      os: options.build?.os ?? platform(),
      os_version: options.build?.os_version ?? release(),
      arch: options.build?.arch ?? process.arch,
    };
    this.resource = {
      service_name: options.serviceName,
      runtime: options.runtime,
      process_epoch: randomUUID(),
      pid: process.pid,
      parent_pid: process.ppid || null,
      process_started_at: new Date(this.startedAtMs).toISOString(),
    };
    this.minimumLevel = severityValue(options.level ?? diagnosticLevel());
    this.enqueue(this.lifecycle('started', 'process_started'));
  }

  static fromEnvironment(serviceName: string, runtimeName: DiagnosticResource['runtime']): DiagnosticRecorder {
    return new DiagnosticRecorder({
      directory: process.env.EXEC_DIAGNOSTICS_DIR,
      serviceName,
      runtime: runtimeName,
    });
  }

  childStarted(childName: string, pid: number, generation = 1): void {
    if (!safeName(childName) || !Number.isSafeInteger(pid) || pid <= 0 || !positive(generation)) return;
    const event: ChildStartedEvent = {
      ...this.base('info'), kind: 'child.started',
      attributes: { child_name: childName, child_pid: pid, generation },
    };
    this.enqueue(event);
  }

  childRestarted(childName: string, generation: number, restartCount: number, reasonCode: string): void {
    if (!safeName(childName) || !positive(generation) || !positive(restartCount) || !safeName(reasonCode)) return;
    const event: ChildRestartedEvent = {
      ...this.base('warn'), kind: 'child.restarted',
      attributes: { child_name: childName, generation, restart_count: restartCount, reason_code: reasonCode },
    };
    this.enqueue(event);
  }

  childExited(input: ChildExitInput): void {
    if (!safeName(input.childName) || !validExitCode(input.exitCode) || !validSignal(input.signal)) return;
    const abnormal = input.signal !== null || (input.exitCode !== null && input.exitCode !== 0);
    const event: ChildExitedEvent = {
      ...this.base(abnormal ? 'warn' : 'info'), kind: 'child.exited',
      attributes: {
        child_name: input.childName,
        exit_code: input.exitCode,
        signal: input.signal,
        abnormal,
        stderr_tail: abnormal ? input.stderrTail.slice(0, STDERR_LINE_COUNT) : [],
      },
    };
    this.enqueue(event);
  }

  sessionOperation(input: HarnessSessionOperationInput): void {
    if (!safeRequestId(input.requestId) || !nonNegativeDuration(input.durationMs)) return;
    const event: HarnessSessionOperationEvent = {
      ...this.base(input.outcomeCode === 'ready' || input.outcomeCode === 'reused' ? 'info' : 'warn'),
      correlation: { request_id: input.requestId },
      kind: 'harness.session_operation',
      attributes: {
        operation: input.operation,
        outcome_code: input.outcomeCode,
        duration_ms: input.durationMs,
      },
    };
    this.enqueue(event);
  }

  /** Flushes at process shutdown. It is bounded by the already-owned queue. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.enqueue(this.lifecycle('shutdown', 'process_stopping'), true);
    this.scheduleFlush();
    while (this.flushTask || this.queue.length > 0) {
      const active = this.flushTask;
      if (active) await active;
      else this.scheduleFlush();
    }
  }

  private lifecycle(
    state: RecorderLifecycleEvent['attributes']['state'],
    reasonCode: string,
  ): RecorderLifecycleEvent {
    return { ...this.base('info'), kind: 'recorder.lifecycle', attributes: { state, reason_code: reasonCode } };
  }

  private base(severity: DiagnosticSeverity): Omit<DiagnosticBase, 'dropped_since_last'> & { dropped_since_last: number } {
    const now = this.now();
    return {
      schema_version: 1,
      severity,
      occurred_at_ms: now,
      monotonic_ms: Number((process.hrtime.bigint() - this.startedAtMonotonic) / 1_000_000n),
      sequence: ++this.sequence,
      dropped_since_last: 0,
      build: this.build,
      resource: this.resource,
    };
  }

  private enqueue(event: DiagnosticEventSchema, force = false): void {
    if (!force && (this.closed || severityValue(event.severity) < this.minimumLevel)) return;
    if (this.queue.length >= QUEUE_CAPACITY) {
      if (!force) {
        this.dropped += 1;
        return;
      }
      // Preserve shutdown evidence by replacing the oldest queued normal
      // record. The loss is reported on the retained terminal record.
      this.queue.shift();
      this.dropped += 1;
    }
    this.queue.push(event);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTask) return;
    this.flushTask = this.flush().finally(() => {
      this.flushTask = undefined;
      // close() deliberately adds one final lifecycle event after setting the
      // closed bit. It still needs this writer turn, while later public calls
      // are rejected by enqueue().
      if (this.queue.length > 0) this.scheduleFlush();
    });
  }

  private async flush(): Promise<void> {
    try {
      if (!this.options.directory) {
        this.dropped += this.queue.length;
        this.queue.length = 0;
        return;
      }
      await this.prepareDirectory();
      while (this.queue.length > 0) {
        const event = this.queue.shift();
        if (!event) continue;
        const line = `${JSON.stringify({ ...event, dropped_since_last: this.dropped })}\n`;
        if (Buffer.byteLength(line) > SEGMENT_MAX_BYTES) {
          this.dropped += 1;
          continue;
        }
        const segment = await this.segmentFor(line, event.sequence);
        try {
          await appendFile(segment.path, line, { encoding: 'utf8', mode: 0o600 });
          segment.bytes += Buffer.byteLength(line);
          this.dropped = 0;
        } catch {
          this.dropped += 1;
        }
      }
    } catch {
      // Filesystems can be full, unavailable, or pre-first-unlock. Diagnostics
      // never turn those conditions into an application failure.
      this.dropped += this.queue.length;
      this.queue.length = 0;
    }
  }

  private async prepareDirectory(): Promise<void> {
    const directory = this.options.directory;
    if (!directory) return;
    if (this.directoryPrepared) return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    await this.prune(directory);
    this.directoryPrepared = true;
  }

  private async segmentFor(line: string, sequence: number): Promise<Segment> {
    const directory = this.options.directory;
    if (!directory) throw new Error('diagnostic directory is unavailable');
    const bytes = Buffer.byteLength(line);
    if (this.segment && this.segment.bytes + bytes <= SEGMENT_MAX_BYTES) return this.segment;
    // The sequence is unique for this process epoch, unlike Date.now() when a
    // saturated queue rolls more than one segment in the same millisecond.
    const path = join(directory, `events-${this.resource.process_epoch}-${sequence}.jsonl`);
    this.segment = { path, bytes: 0 };
    await this.prune(directory);
    return this.segment;
  }

  private async prune(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    const candidates = await Promise.all(entries
      .filter((entry) => entry.isFile() && entry.name.startsWith('events-') && entry.name.endsWith('.jsonl'))
      .map(async (entry) => {
        const path = join(directory, entry.name);
        const metadata = await stat(path);
        return { path, modifiedMs: metadata.mtimeMs, bytes: metadata.size };
      }));
    let total = 0;
    const retained = [] as typeof candidates;
    for (const candidate of candidates) {
      if (this.now() - candidate.modifiedMs > RETENTION_MS) {
        await rm(candidate.path, { force: true });
      } else {
        retained.push(candidate);
        total += candidate.bytes;
      }
    }
    retained.sort((left, right) => left.modifiedMs - right.modifiedMs);
    while (total > RETENTION_BYTES && retained.length > 0) {
      const oldest = retained.shift();
      if (!oldest) break;
      await rm(oldest.path, { force: true });
      total -= oldest.bytes;
    }
  }
}

function diagnosticLevel(): DiagnosticSeverity {
  switch (process.env.EXEC_DIAGNOSTIC_LEVEL) {
    case 'debug': return 'debug';
    case 'warn': return 'warn';
    case 'error': return 'error';
    case 'fatal': return 'fatal';
    default: return 'info';
  }
}

function severityValue(value: DiagnosticSeverity): number {
  return ['debug', 'info', 'warn', 'error', 'fatal'].indexOf(value);
}

function buildChannel(): DiagnosticBuild['channel'] {
  if (process.env.EXEC_BUILD_CHANNEL === 'packaged') return 'packaged';
  if (process.env.EXEC_BUILD_CHANNEL === 'service') return 'service';
  return 'development';
}

function safeName(value: string): boolean {
  return /^[a-z][a-z0-9_-]{0,63}$/.test(value);
}

function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function validExitCode(value: number | null): boolean {
  return value === null || (Number.isSafeInteger(value) && value >= 0 && value <= 255);
}

function validSignal(value: string | null): boolean {
  return value === null || /^SIG[A-Z0-9]{1,30}$/.test(value);
}

function safeRequestId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function nonNegativeDuration(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 24 * 60 * 60 * 1_000;
}

/** Redact common secret and path forms before a tail ever enters memory. */
export function redactDiagnosticText(value: string, workspaceRoot?: string): string {
  let text = Buffer.from(value).subarray(0, STDERR_LINE_BYTES).toString('utf8');
  for (const root of [workspaceRoot, process.env.HOME, homedir()]) {
    if (root) text = text.split(root).join(root === workspaceRoot ? '$WORKSPACE' : '~');
  }
  return text
    .replace(/(authorization|bearer|token|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/g, '[REDACTED]')
    .replace(/:\/\/[^\s/@]+@/g, '://[REDACTED]@');
}

let processRecorder: ChildLifecycleRecorder | undefined;

export function configureProcessDiagnostics(recorder: ChildLifecycleRecorder | undefined): void {
  processRecorder = recorder;
}

export function processDiagnostics(): ChildLifecycleRecorder | undefined {
  return processRecorder;
}
