import type { ScaffoldTemplate } from '../../../entities/workspace/model/scaffold.js';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { metrics } from '../../../platform/metrics/index.js';
import {
  LOCAL_HOST_ID,
  extractHostIdFromId,
  formatHostDisplayPath,
  invokeOnHost,
  isRemoteHostId,
  listSshHosts,
  toVirtualRemotePath,
} from '../../../platform/tauri/hosts.js';
import { isOperationActive, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { waitForOperation } from '../../../platform/tauri/projects/operations.js';
import type { ProjectSummary } from '../model/types.js';

const OPAQUE_PROJECT_ID = /^proj_[0-9a-f]+$/i;

export type MemoryNewProjectMode = 'create' | 'clone' | 'open';

export interface MemoryNewProjectInput {
  mode: MemoryNewProjectMode;
  hostId: string;
  name?: string;
  template?: ScaffoldTemplate;
  url?: string;
  location: string;
}

export function qualifyRemoteMemoryProject(hostId: string, project: ProjectSummary): ProjectSummary {
  const existingHost = extractHostIdFromId(project.project_id);
  const rawAliases = project.scope_aliases ?? [];
  const qualifiedAliases = rawAliases.map((alias) => {
    if (extractHostIdFromId(alias) !== LOCAL_HOST_ID) return alias;
    return alias.startsWith('/') ? toVirtualRemotePath(hostId, alias) : `${hostId}__${alias}`;
  });
  let projectId = project.project_id;
  if (existingHost === LOCAL_HOST_ID) {
    if (OPAQUE_PROJECT_ID.test(project.project_id)) {
      const pathAlias = rawAliases.find((alias) => alias.startsWith('/'));
      if (pathAlias) {
        projectId = toVirtualRemotePath(hostId, pathAlias);
        const qualifiedOpaque = `${hostId}__${project.project_id}`;
        if (!qualifiedAliases.includes(qualifiedOpaque)) {
          qualifiedAliases.push(qualifiedOpaque);
        }
      } else {
        projectId = `${hostId}__${project.project_id}`;
      }
    } else {
      projectId = toVirtualRemotePath(hostId, project.project_id);
    }
  }
  return {
    ...project,
    project_id: projectId,
    ...(qualifiedAliases.length > 0 ? { scope_aliases: qualifiedAliases } : {}),
  };
}

export async function aggregateRemoteMemoryProjects(
  localProjects: readonly ProjectSummary[],
): Promise<ProjectSummary[]> {
  const snapshot = await listSshHosts().catch(() => null);
  const hosts = Array.isArray(snapshot?.hosts)
    ? snapshot.hosts.filter((host) => host.state === 'connected')
    : [];
  if (hosts.length === 0) return [...localProjects];

  const remoteBatches = await Promise.all(
    hosts.map(async (host) => {
      try {
        const items = await invokeOnHost<ProjectSummary[]>(host.id, 'memory_project_list', {});
        return Array.isArray(items)
          ? items.map((item) => qualifyRemoteMemoryProject(host.id, item))
          : [];
      } catch {
        return [];
      }
    }),
  );

  const seen = new Set(localProjects.map((project) => project.project_id));
  const merged = [...localProjects];
  for (const batch of remoteBatches) {
    for (const item of batch) {
      if (!seen.has(item.project_id)) {
        seen.add(item.project_id);
        merged.push(item);
      }
    }
  }
  return merged;
}

async function resolveHostOperation(
  hostId: string,
  accepted: OperationSnapshot<Repository>,
): Promise<Repository> {
  if (accepted.state === 'succeeded' && accepted.result) return accepted.result;
  if (!isRemoteHostId(hostId)) return waitForOperation(accepted);

  let current: OperationSnapshot<Repository> | null = accepted;
  const deadline = Date.now() + 120_000;
  while (current && isOperationActive(current) && Date.now() < deadline) {
    const { promise, resolve } = Promise.withResolvers<void>();
    window.setTimeout(resolve, 250);
    await promise;
    current = await invokeOnHost<OperationSnapshot<Repository> | null>(hostId, 'get_operation', {
      operation_id: accepted.id,
    });
  }
  if (current?.state === 'succeeded' && current.result) return current.result;
  throw new Error("Couldn't complete the project operation. Try again.");
}

export async function createOrOpenMemoryProject(
  input: MemoryNewProjectInput,
  refreshProjects: () => Promise<ProjectSummary[]>,
): Promise<ProjectSummary> {
  const remote = isRemoteHostId(input.hostId);
  const cleanLocation = remote
    ? formatHostDisplayPath(input.location.trim())
    : input.location.trim();

  let accepted: OperationSnapshot<Repository>;
  if (input.mode === 'create') {
    accepted = await invokeOnHost<OperationSnapshot<Repository>>(input.hostId, 'start_scaffold', {
      name: (input.name ?? '').trim(),
      parent: cleanLocation,
      template: input.template ?? 'empty',
    });
  } else if (input.mode === 'clone') {
    accepted = await invokeOnHost<OperationSnapshot<Repository>>(input.hostId, 'start_clone', {
      url: (input.url ?? '').trim(),
      location: cleanLocation,
    });
  } else {
    accepted = await invokeOnHost<OperationSnapshot<Repository>>(input.hostId, 'start_register_repository', {
      path: cleanLocation,
    });
  }

  const repo = await resolveHostOperation(input.hostId, accepted);
  metrics.inc('exec_ui_feature_used_total', { feature: remote ? 'hosts' : 'memory' });

  const qualifiedPath = remote ? toVirtualRemotePath(input.hostId, repo.path) : repo.path;
  const qualifiedRepoId = remote && extractHostIdFromId(repo.id) === LOCAL_HOST_ID
    ? `${input.hostId}__${repo.id}`
    : repo.id;

  const refreshed = await refreshProjects().catch(() => [] as ProjectSummary[]);
  const matched = refreshed.find(
    (item) =>
      item.project_id === qualifiedPath
      || item.scope_aliases?.includes(qualifiedPath)
      || item.scope_aliases?.includes(qualifiedRepoId),
  );
  if (matched) return matched;

  return {
    project_id: qualifiedPath,
    scope_aliases: [qualifiedRepoId, qualifiedPath],
    display_name: repo.name || qualifiedPath.split('/').filter(Boolean).pop() || 'Project',
    memory_count: 0,
    candidate_count: 0,
    trajectory_count: 0,
    processing_count: 0,
  };
}
