import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onSshHostsChanged } from '../../../platform/tauri/hosts.js';
import { listProjects } from '../api/client.js';
import {
  canonicalProjectSelection,
  decodeProjectSelection,
  defaultProjectSelection,
  encodeProjectSelection,
} from '../model/project-selection.js';
import type { ProjectSummary } from '../model/types.js';

const STORAGE_KEY = 'exec.memory.project-selection.v1';

function readPreference(storageKey: string | null): string | null | undefined {
  if (!storageKey) return undefined;
  try {
    return typeof window === 'undefined'
      ? undefined
      : decodeProjectSelection(window.localStorage.getItem(storageKey));
  } catch {
    return undefined;
  }
}

function writePreference(storageKey: string | null, projectId: string | null): void {
  if (!storageKey) return;
  try {
    window.localStorage.setItem(storageKey, encodeProjectSelection(projectId));
  } catch {
    // Convenience persistence must never prevent an in-memory project switch.
  }
}

export interface UseMemoryProjectOptions {
  activeProjectId?: string | null;
  userId?: string | null;
}

export interface UseMemoryProjectResult {
  projectId: string | null;
  projects: ProjectSummary[];
  loading: boolean;
  error: string | null;
  selectProject: (projectId: string | null) => void;
  registerProject: (project: ProjectSummary) => void;
  refresh: () => Promise<void>;
}
export function useMemoryProject({ activeProjectId, userId }: UseMemoryProjectOptions): UseMemoryProjectResult {
  const storageKey = userId ? `${STORAGE_KEY}:${userId}` : null;
  const stored = useMemo(() => readPreference(storageKey), [storageKey]);
  const [chosen, setChosen] = useState<{ key: string | null; projectId: string | null } | null>(null);
  const remembered = chosen?.key === storageKey ? chosen.projectId : stored;
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [createdProjects, setCreatedProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedUserId, setLoadedUserId] = useState<string | null | undefined>();
  const requestSequence = useRef(0);
  const selectedUserId = userId ?? null;

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current;
    try {
      setLoading(true);
      setError(null);
      const next = await listProjects();
      if (sequence !== requestSequence.current) return;
      setProjects(next);
      setLoadedUserId(selectedUserId);
    } catch {
      if (sequence !== requestSequence.current) return;
      setProjects([]);
      setLoadedUserId(selectedUserId);
      setError('Memory projects are unavailable right now.');
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [selectedUserId]);

  useEffect(() => {
    void refresh();
    const off = onSshHostsChanged(() => void refresh());
    return () => {
      void off.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [refresh]);

  const selectProject = useCallback((projectId: string | null) => {
    setChosen({ key: storageKey, projectId });
    writePreference(storageKey, projectId);
  }, [storageKey]);

  const registerProject = useCallback((project: ProjectSummary) => {
    setCreatedProjects((prev) => [
      ...prev.filter((item) => item.project_id !== project.project_id),
      project,
    ]);
    selectProject(project.project_id);
    void refresh();
  }, [refresh, selectProject]);

  const currentUser = loadedUserId === selectedUserId;
  const visibleProjects = useMemo(() => {
    if (!currentUser) return [];
    const seen = new Set(projects.map((project) => project.project_id));
    const extra = createdProjects.filter((project) => !seen.has(project.project_id));
    return extra.length > 0 ? [...projects, ...extra] : projects;
  }, [createdProjects, currentUser, projects]);
  const canonicalActive = canonicalProjectSelection(activeProjectId, visibleProjects);
  const canonicalRemembered = canonicalProjectSelection(remembered, visibleProjects);
  const validRemembered = canonicalRemembered && currentUser
    && canonicalRemembered !== canonicalActive
    && !visibleProjects.some((project) => project.project_id === canonicalRemembered)
      ? undefined
      : canonicalRemembered;

  return useMemo(() => ({
    projectId: defaultProjectSelection(validRemembered, canonicalActive),
    projects: visibleProjects,
    loading: loading || !currentUser,
    error: currentUser ? error : null,
    selectProject,
    registerProject,
    refresh,
  }), [canonicalActive, currentUser, error, loading, refresh, registerProject, selectProject, validRemembered, visibleProjects]);
}
