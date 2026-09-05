import type { DiagnosticBuild, DiagnosticEventSchema, DiagnosticResource } from './contract.js';

type FatalV0 = {
  readonly schema_version: 0;
  readonly kind?: 'panic' | 'previous_run.unclean';
  readonly status?: 'running';
  readonly sequence?: number;
  readonly occurred_at_ms?: number;
  readonly observed_at_ms?: number;
  readonly monotonic_ms?: number;
  readonly build?: DiagnosticBuild;
  readonly prior_build?: DiagnosticBuild;
  readonly process?: {
    readonly epoch?: string;
    readonly pid?: number;
    readonly parent_pid?: number | null;
    readonly started_at?: string;
  };
  readonly prior_process?: {
    readonly epoch?: string;
    readonly pid?: number;
    readonly parent_pid?: number | null;
    readonly started_at?: string;
  };
  readonly primary_written?: boolean;
  readonly classification?: 'signal_terminated' | 'panic_correlated' | 'unknown_abrupt';
  readonly signal?: string | null;
};

/**
 * Converts retained Desktop Fatal Evidence v0 objects into the generated v1
 * envelope. v0 stays readable forever; writers never emit it after C1.
 */
export function migrateFatalV0(value: unknown): DiagnosticEventSchema {
  const record = value as FatalV0;
  if (
    record.schema_version !== 0 ||
    (record.kind !== 'panic' && record.kind !== 'previous_run.unclean' && record.status !== 'running')
  ) {
    throw new Error('unsupported fatal evidence record');
  }
  const build = requireBuild(record.build ?? record.prior_build);
  const resource = requireResource(record.process ?? record.prior_process);
  const base = {
    schema_version: 1 as const,
    severity: record.kind === 'panic' ? ('fatal' as const) : ('warn' as const),
    occurred_at_ms: record.occurred_at_ms ?? record.observed_at_ms ?? parseTimestamp(resource.process_started_at),
    monotonic_ms: record.monotonic_ms ?? 0,
    sequence: record.sequence ?? 0,
    dropped_since_last: 0,
    build,
    resource,
  };
  if (record.kind === 'panic') {
    return {
      ...base,
      kind: 'desktop.panic',
      attributes: { primary_written: record.primary_written === true },
    };
  }
  if (record.status === 'running') {
    return {
      ...base,
      kind: 'recorder.lifecycle',
      attributes: { state: 'started', reason_code: 'migrated_v0_running' },
    };
  }
  if (!record.classification) throw new Error('missing previous-run classification');
  return {
    ...base,
    kind: 'previous_run.unclean',
    attributes: { classification: record.classification, signal: record.signal ?? null },
  };
}

function requireBuild(value: DiagnosticBuild | undefined): DiagnosticBuild {
  if (!value) throw new Error('missing fatal evidence build identity');
  return value;
}

function requireResource(value: FatalV0['process']): DiagnosticResource {
  if (!value || typeof value.epoch !== 'string' || typeof value.pid !== 'number' || typeof value.started_at !== 'string') {
    throw new Error('missing fatal evidence process identity');
  }
  return {
    service_name: 'exec.desktop',
    runtime: 'desktop',
    process_epoch: value.epoch,
    pid: value.pid,
    parent_pid: value.parent_pid ?? null,
    process_started_at: value.started_at,
  };
}

function parseTimestamp(value: string): number {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) throw new Error('missing fatal evidence timestamp');
  return timestamp;
}
