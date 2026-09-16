import type {
  LoopDefinitionInput,
  LoopDiagnostics,
  LoopRun,
  LoopState,
  LoopView,
  LoopWorkspaceEntry,
  ReportRead,
  RunLocation,
  StartRunOutcome,
  TeamLoopList,
} from './model/contracts.js';
import { getPreviewLoops } from './preview.js';
import type { ServiceError } from '../../platform/tauri/operations.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

const cloudUnavailable = (): Promise<never> =>
  Promise.reject({
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  } satisfies ServiceError);

export const loopList = (): Promise<LoopView[]> =>
  isBrowserPreview ? Promise.resolve(getPreviewLoops()) : invokeFinite('exec_list_loops');

export const loopGet = (loopId: string): Promise<LoopView> =>
  invokeFinite('exec_get_loop', { loop_id: loopId });

export const loopCreate = (definition: LoopDefinitionInput): Promise<LoopView> =>
  invokeFinite('exec_create_loop', { definition });

export const loopUpdate = (
  loopId: string,
  expectedVersion: number,
  definition: LoopDefinitionInput,
  state?: LoopState,
): Promise<LoopView> =>
  invokeFinite('exec_update_loop', {
    loop_id: loopId,
    expected_version: expectedVersion,
    definition,
    state: state ?? null,
  });

export const loopDelete = (loopId: string, expectedVersion: number): Promise<void> =>
  invokeFinite('exec_delete_loop', { loop_id: loopId, expected_version: expectedVersion });

/** One newest-first Run page, continued from a durable cursor rather than an offset. */
export const loopRunList = (
  loopId: string,
  limit?: number,
  after?: { createdAtMs: number; id: string } | null,
): Promise<LoopRun[]> =>
  isBrowserPreview
    ? Promise.resolve(
        after
          ? []
          : getPreviewLoops()
              .filter((loop) => loop.id === loopId)
              .flatMap((loop) => (loop.latestRun ? [loop.latestRun] : [])),
      )
    : invokeFinite('exec_list_loop_runs', {
        loop_id: loopId,
        limit: limit ?? null,
        after_created_at_ms: after?.createdAtMs ?? null,
        after_run_id: after?.id ?? null,
      });

export const loopRunStart = (loopId: string, requestId: string): Promise<StartRunOutcome> =>
  invokeFinite('exec_start_loop_run', { loop_id: loopId, request_id: requestId });

export const loopRunStop = (runId: string, expectedVersion: number): Promise<LoopRun> =>
  invokeFinite('exec_stop_loop_run', { run_id: runId, expected_version: expectedVersion });

export const loopRunRetry = (runId: string, expectedVersion: number): Promise<LoopRun> =>
  invokeFinite('exec_retry_loop_run', { run_id: runId, expected_version: expectedVersion });

export const loopSyncRetry = (target: 'loop' | 'run', targetId: string): Promise<void> =>
  invokeFinite('exec_retry_loop_sync', { target, target_id: targetId });

export const loopRunLocation = (runId: string): Promise<RunLocation> =>
  invokeFinite('exec_open_loop_run', { run_id: runId });

export const loopRunReport = (
  projectId: string,
  loopId: string,
  runId: string,
): Promise<ReportRead> =>
  invokeFinite('exec_read_loop_run_report', {
    project_id: projectId,
    loop_id: loopId,
    run_id: runId,
  });

export const loopAttentionAcknowledge = (runId: string): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('exec_acknowledge_loop_attention', { run_id: runId });

export const loopDiagnostics = (): Promise<LoopDiagnostics> =>
  isBrowserPreview
    ? Promise.resolve({
        subsystems: [],
        waitingDepth: 0,
        executingDepth: 0,
        projectsAtCapacity: 0,
        oldestWaitingAgeMs: null,
        outboxDepth: 0,
      })
    : invokeFinite('exec_loop_diagnostics');

export const loopWorkspaceList = (): Promise<LoopWorkspaceEntry[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('exec_list_loop_workspaces');

export const cloudLoopList = (organizationId: string, projectId?: string): Promise<TeamLoopList> =>
  isBrowserPreview
    ? cloudUnavailable()
    : invokeFinite<TeamLoopList>('cloud_loop_list', {
      organization_id: organizationId,
      project_id: projectId ?? null,
      cursor: null,
      limit: null,
    });

export const cloudLoopRuns = (organizationId: string, loopId: string): Promise<unknown> =>
  isBrowserPreview
    ? cloudUnavailable()
    : invokeFinite('cloud_loop_runs', {
      organization_id: organizationId,
      loop_id: loopId,
      cursor: null,
      limit: null,
    });
