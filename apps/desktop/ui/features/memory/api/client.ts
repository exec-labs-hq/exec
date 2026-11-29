/**
 * Typed Tauri IPC client wrappers for the 27 unary memory operations.
 */

import { invokeFinite } from '../../../platform/tauri/client.js';
import { extractHostIdFromId, invokeOnHost, isRemoteHostId } from '../../../platform/tauri/hosts.js';
import { checkedMemoryWrite } from './checkedWrite.js';
import { aggregateRemoteMemoryProjects } from './projects.js';
import type {
  AggregateSyncStatus,
  CandidateDetail,
  CandidateRelation,
  CandidatePage,
  CandidateStatus,
  ContentLevel,
  FeedbackRating,
  ImportStatus,
  MemoryCandidateRecord,
  MemoryDetail,
  MemoryStatus,
  MemoryOverview,
  MemoryPage,
  MemoryRecord,
  NoteReadRef,
  MemoryScopeKind,
  MemorySearchPage,
  ProjectSummary,
  SourceDescriptor,
  SourceMcpConfigResult,
  TrajectoryDetail,
  TrajectoryPage,
} from '../model/types.js';
import type { MemorySettings, MemorySettingsPatch } from '../model/settings.js';
import type { ChatProcessing } from '../model/chat-processing.js';
import type { ProcessingStatus } from '../model/processing.js';

export const fetchMemoryOverview = (): Promise<MemoryOverview> =>
  invokeFinite<MemoryOverview>('memory_overview', {});

export const searchMemories = ({ hostId, ...args }: {
  hostId?: string;
  query: string;
  task?: string | null;
  project_id?: string | null;
  labels?: string[];
  status?: MemoryStatus;
  include_global?: boolean;
  limit?: number;
}): Promise<MemorySearchPage> =>
  invokeOnHost<MemorySearchPage>(hostId ?? extractHostIdFromId(args.project_id), 'memory_search', args);

export const getMemory = (memoryId: string, projectId?: string | null): Promise<MemoryDetail> => {
  const memoryHost = extractHostIdFromId(memoryId);
  const projectHost = extractHostIdFromId(projectId);
  const hostId = isRemoteHostId(memoryHost) ? memoryHost : projectHost;
  return invokeOnHost<MemoryDetail>(hostId, 'memory_get', {
    memory_id: memoryId,
    ...(projectId && projectHost === hostId ? { project_id: projectId } : {}),
  });
};

export const createMemory = ({ hostId, ...args }: {
  hostId?: string;
  operation_id: string;
  title: string;
  body: string;
  labels?: string[];
  applies_when?: string | null;
  refs?: string[];
  scope_kind: MemoryScopeKind;
  scope_id?: string | null;
}): Promise<MemoryRecord> =>
  checkedMemoryWrite<MemoryRecord>('memory_create', args, hostId ?? extractHostIdFromId(args.scope_id));

export const updateMemory = (args: {
  memory_id: string;
  read_ref?: NoteReadRef | null;
  operation_id?: string;
  title: string;
  body: string;
  labels?: string[];
  applies_when?: string | null;
  refs?: string[];
  scope_kind: MemoryScopeKind;
  scope_id?: string | null;
}): Promise<MemoryRecord> =>
  checkedMemoryWrite<MemoryRecord>('memory_update', args, extractHostIdFromId(args.memory_id));

export const archiveMemory = (memoryId: string, readRef?: NoteReadRef | null, operationId?: string): Promise<MemoryRecord> =>
  checkedMemoryWrite<MemoryRecord>('memory_archive', { memory_id: memoryId,
    ...(readRef ? { read_ref: readRef } : {}), ...(operationId ? { operation_id: operationId } : {}),
  });

export const restoreMemory = (memoryId: string, readRef?: NoteReadRef | null, operationId?: string): Promise<MemoryRecord> =>
  checkedMemoryWrite<MemoryRecord>('memory_restore', { memory_id: memoryId,
    ...(readRef ? { read_ref: readRef } : {}), ...(operationId ? { operation_id: operationId } : {}),
  });

export const resolveMemoryConflict = ({ hostId, ...args }: {
  hostId?: string; operation_id: string; resolution_token: string; read_ref: NoteReadRef;
}): Promise<{ resolved: boolean }> =>
  checkedMemoryWrite('memory_conflict_resolve', args, hostId);

export const listMemories = ({ hostId, ...args }: {
  hostId?: string;
  status?: MemoryStatus;
  query?: string | null;
  project_id?: string | null;
  limit?: number;
  cursor?: string | null;
} = {}): Promise<MemoryPage> =>
  invokeOnHost<MemoryPage>(hostId ?? extractHostIdFromId(args.project_id), 'memory_list', args);

export const submitMemoryFeedback = (args: {
  memory_id: string;
  rating: FeedbackRating;
  note?: string | null;
}): Promise<{ recorded: boolean }> =>
  invokeFinite<{ recorded: boolean }>('memory_feedback', args);

export const listCandidates = (args?: {
  status?: CandidateStatus;
  project_id?: string | null;
  limit?: number;
  cursor?: string | null;
}): Promise<CandidatePage> =>
  invokeFinite<CandidatePage>('memory_candidate_list', args ?? {});

export const listProjects = async (): Promise<ProjectSummary[]> => {
  const localProjects = await invokeFinite<ProjectSummary[]>('memory_project_list', {});
  return aggregateRemoteMemoryProjects(localProjects);
};

export const getCandidate = (candidateId: string): Promise<CandidateDetail> =>
  invokeFinite<CandidateDetail>('memory_candidate_get', { candidate_id: candidateId });

export const updateCandidate = (args: {
  candidate_id: string;
  title: string;
  body: string;
  scope_kind: MemoryScopeKind;
  scope_id?: string | null;
}): Promise<MemoryCandidateRecord> =>
  invokeFinite<MemoryCandidateRecord>('memory_candidate_update', args);

export const approveCandidate = (args: {
  candidate_id: string;
  read_ref?: NoteReadRef | null;
  operation_id?: string;
  title?: string;
  body?: string;
  scope_kind?: MemoryScopeKind;
  scope_id?: string | null;
  relation?: CandidateRelation;
  target_memory_id?: string;
}): Promise<MemoryRecord> =>
  checkedMemoryWrite<MemoryRecord>('memory_candidate_approve', args);

export const dismissCandidate = (candidateId: string): Promise<{ dismissed: boolean }> =>
  invokeFinite<{ dismissed: boolean }>('memory_candidate_dismiss', { candidate_id: candidateId });

export const listTrajectories = (args?: {
  project_id?: string | null;
  harness_id?: string | null;
  outcome?: string | null;
  query?: string | null;
  limit?: number;
  cursor?: string | null;
}): Promise<TrajectoryPage> =>
  invokeFinite<TrajectoryPage>('memory_trajectory_list', args ?? {});

export const getTrajectory = (
  trajectoryId: string,
  page?: { limit?: number; cursor?: string },
): Promise<TrajectoryDetail> =>
  invokeFinite<TrajectoryDetail>('memory_trajectory_get', { trajectory_id: trajectoryId, ...page });

export const listSources = (): Promise<SourceDescriptor[]> =>
  invokeFinite<SourceDescriptor[]>('memory_source_list', {});

export const configureSource = (args: {
  source_id: string;
  enabled?: boolean;
  content_level?: ContentLevel;
}): Promise<SourceDescriptor> =>
  invokeFinite<SourceDescriptor>('memory_source_configure', args);

export const refreshSource = (sourceId: string): Promise<SourceDescriptor> =>
  invokeFinite<SourceDescriptor>('memory_source_refresh', { source_id: sourceId });

export const deleteSourceData = (sourceId: string): Promise<{ purged: boolean }> =>
  invokeFinite<{ purged: boolean }>('memory_source_data_delete', { source_id: sourceId });

export const configureSourceMcp = (sourceId: string): Promise<SourceMcpConfigResult> =>
  invokeFinite<SourceMcpConfigResult>('memory_source_mcp_configure', { source_id: sourceId });

export const startImport = (sourceId: string): Promise<ImportStatus> =>
  invokeFinite<ImportStatus>('memory_import_start', { source_id: sourceId });

export const cancelImport = (sourceId: string): Promise<ImportStatus> =>
  invokeFinite<ImportStatus>('memory_import_cancel', { source_id: sourceId });

export const getImportStatus = (sourceId: string): Promise<ImportStatus> =>
  invokeFinite<ImportStatus>('memory_import_status', { source_id: sourceId });

export const startReindex = (): Promise<{ reindexing: boolean }> =>
  invokeFinite<{ reindexing: boolean }>('memory_reindex_start', {});

export const startSync = (sourceId?: string | null): Promise<AggregateSyncStatus> =>
  invokeFinite<AggregateSyncStatus>('memory_sync_start', { source_id: sourceId ?? null });

export const cancelSync = (sourceId?: string | null): Promise<AggregateSyncStatus> =>
  invokeFinite<AggregateSyncStatus>('memory_sync_cancel', { source_id: sourceId ?? null });

export const getSyncStatus = (): Promise<AggregateSyncStatus> =>
  invokeFinite<AggregateSyncStatus>('memory_sync_status', {});

export const getMemorySettings = (): Promise<MemorySettings> =>
  invokeFinite<MemorySettings>('memory_settings_get', {});

export const updateMemorySettings = (patch: MemorySettingsPatch): Promise<MemorySettings> =>
  invokeFinite<MemorySettings>('memory_settings_update', { patch });

export const getProcessingStatus = (projectId?: string | null): Promise<ProcessingStatus> =>
  invokeFinite<ProcessingStatus>('memory_processing_status', { project_id: projectId ?? null });

export const retryIndexJob = (jobId: string): Promise<void> =>
  invokeFinite<void>('memory_processing_retry', { job_id: jobId });

export const getChatProcessing = (trajectoryIds: readonly string[]): Promise<ChatProcessing[]> =>
  invokeFinite<ChatProcessing[]>('memory_chat_processing', { trajectory_ids: trajectoryIds });

/** Starts the chat now. The answer is the chat's new state, so callers never guess it. */
export const processTrajectory = (trajectoryId: string): Promise<ChatProcessing> =>
  invokeFinite<ChatProcessing>('memory_trajectory_process', { trajectory_id: trajectoryId });

export const skipTrajectory = (trajectoryId: string): Promise<ChatProcessing> =>
  invokeFinite<ChatProcessing>('memory_trajectory_skip', { trajectory_id: trajectoryId });
