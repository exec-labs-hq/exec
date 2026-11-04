/**
 * Canonical cross-runtime diagnostic contract.
 *
 * This is intentionally a closed, TypeScript-authored schema source. Runtime
 * adapters may only construct one of these typed variants: accepting an
 * arbitrary attribute map would turn diagnostics into an accidental sink for
 * prompts, commands, paths, and credentials.
 */

export type DiagnosticRuntime = 'desktop' | 'core' | 'engine' | 'api';
export type DiagnosticSeverity = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface DiagnosticBuild {
  readonly app_version: string;
  readonly commit_sha: string;
  readonly channel: 'development' | 'packaged' | 'service';
  readonly os: string;
  readonly os_version: string;
  readonly arch: string;
}

export interface DiagnosticResource {
  readonly service_name: string;
  readonly runtime: DiagnosticRuntime;
  readonly process_epoch: string;
  readonly pid: number;
  readonly parent_pid: number | null;
  readonly process_started_at: string;
}

/** W3C-shaped IDs. Adapters validate their exact hexadecimal lengths. */
export interface DiagnosticCorrelation {
  readonly request_id?: string;
  readonly trace_id?: string;
  readonly span_id?: string;
  readonly parent_span_id?: string;
  readonly user_id?: string;
  readonly organization_id?: string;
}

export interface DiagnosticBase {
  readonly schema_version: 1;
  readonly severity: DiagnosticSeverity;
  readonly occurred_at_ms: number;
  readonly monotonic_ms: number;
  readonly sequence: number;
  readonly dropped_since_last: number;
  readonly build: DiagnosticBuild;
  readonly resource: DiagnosticResource;
  readonly correlation?: DiagnosticCorrelation;
}

export interface RequestAdmittedEvent extends DiagnosticBase {
  readonly kind: 'request.admitted';
  readonly attributes: {
    readonly route: string;
    readonly method: string;
  };
}

export interface RequestCompletedEvent extends DiagnosticBase {
  readonly kind: 'request.completed';
  readonly attributes: {
    readonly route: string;
    readonly method: string;
    readonly status_code: number;
    readonly duration_ms: number;
    readonly outcome: 'ok' | 'error';
  };
}

export interface RequestCancelledEvent extends DiagnosticBase {
  readonly kind: 'request.cancelled';
  readonly attributes: {
    readonly reason_code: string;
  };
}

export interface HealthChangedEvent extends DiagnosticBase {
  readonly kind: 'health.changed';
  readonly attributes: {
    readonly subsystem: string;
    readonly state: 'healthy' | 'recovering' | 'unavailable' | 'unknown';
    readonly reason_code: string;
  };
}

export interface ChildStartedEvent extends DiagnosticBase {
  readonly kind: 'child.started';
  readonly attributes: {
    readonly child_name: string;
    readonly child_pid: number;
    readonly generation: number;
  };
}

export interface ChildRestartedEvent extends DiagnosticBase {
  readonly kind: 'child.restarted';
  readonly attributes: {
    readonly child_name: string;
    readonly generation: number;
    readonly restart_count: number;
    readonly reason_code: string;
  };
}

export interface ChildExitedEvent extends DiagnosticBase {
  readonly kind: 'child.exited';
  readonly attributes: {
    readonly child_name: string;
    readonly exit_code: number | null;
    readonly signal: string | null;
    readonly abnormal: boolean;
    readonly stderr_tail: readonly string[];
  };
}

/**
 * Terminal outcome of a Harness Host attachment operation.
 *
 * The allowlist deliberately excludes session ids, worktree paths, vendor
 * errors, prompts, and raw protocol payloads.
 */
export interface HarnessSessionOperationEvent extends DiagnosticBase {
  readonly kind: 'harness.session_operation';
  readonly attributes: {
    readonly operation: 'session.create' | 'session.resume';
    readonly outcome_code:
      | 'ready'
      | 'reused'
      | 'identity_conflict'
      | 'duplicate_create'
      | 'unknown_harness'
      | 'not_installed'
      | 'needs_sign_in'
      | 'incompatible_version'
      | 'unknown_session'
      | 'unsupported_capability'
      | 'invalid_request'
      | 'capacity_exhausted'
      | 'native_protocol_error'
      | 'timeout'
      | 'internal_error';
    readonly duration_ms: number;
  };
}

export interface RecorderLifecycleEvent extends DiagnosticBase {
  readonly kind: 'recorder.lifecycle';
  readonly attributes: {
    readonly state: 'started' | 'rotated' | 'shutdown' | 'degraded';
    readonly reason_code: string;
  };
}

export interface ClockStepEvent extends DiagnosticBase {
  readonly kind: 'clock.step';
  readonly attributes: {
    readonly delta_ms: number;
  };
}

export interface DesktopPanicEvent extends DiagnosticBase {
  readonly kind: 'desktop.panic';
  readonly attributes: {
    readonly primary_written: boolean;
  };
}

export interface ApiPanicEvent extends DiagnosticBase {
  readonly kind: 'api.panic';
  readonly attributes: {
    readonly route: string;
    readonly panic_type: string;
    readonly stack: string;
  };
}

export interface PreviousRunUncleanEvent extends DiagnosticBase {
  readonly kind: 'previous_run.unclean';
  readonly attributes: {
    readonly classification: 'signal_terminated' | 'panic_correlated' | 'unknown_abrupt';
    readonly signal: string | null;
  };
}

export type DiagnosticEventSchema =
  | RequestAdmittedEvent
  | RequestCompletedEvent
  | RequestCancelledEvent
  | HealthChangedEvent
  | ChildStartedEvent
  | ChildRestartedEvent
  | ChildExitedEvent
  | HarnessSessionOperationEvent
  | RecorderLifecycleEvent
  | ClockStepEvent
  | DesktopPanicEvent
  | ApiPanicEvent
  | PreviousRunUncleanEvent;
