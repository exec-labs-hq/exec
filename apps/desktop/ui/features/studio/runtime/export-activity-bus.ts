import { on } from '../../../platform/tauri/events.js';
import type { EventPayloadMap } from '../../../platform/tauri/event-contract.js';
import {
  studioExportStatus,
  type StudioExportError,
  type StudioExportEvent,
  type StudioExportOutput,
  type StudioExportState,
} from '../../../platform/tauri/studio/export.js';
import { isActiveExportState } from '../timeline/model/export-options.js';

export interface ProjectExportActivity {
  readonly jobId: string;
  readonly projectId: string;
  readonly state: StudioExportState;
  readonly pct: number;
  readonly startedPlanHash: string | null;
  readonly error?: StudioExportError;
  readonly output?: StudioExportOutput;
  readonly seen: boolean;
}

const MAX_TRACKED_PROJECTS = 16;
const byProject = new Map<string, ProjectExportActivity>();
const jobToProject = new Map<string, string>();
const liveRunsByProject = new Map<string, Set<string>>();
const reconcilingJobs = new Set<string>();
const cancelledJobs = new Set<string>();
const listeners = new Set<() => void>();

function recordCancelledJob(jobId: string): void {
  if (!cancelledJobs.has(jobId) && cancelledJobs.size >= MAX_TRACKED_PROJECTS * 2) {
    const oldest = cancelledJobs.values().next().value;
    if (oldest !== undefined) cancelledJobs.delete(oldest);
  }
  cancelledJobs.add(jobId);
}

export const wasExportJobCancelled = (jobId: string) => cancelledJobs.has(jobId);

let subscriberCount = 0;
let retiredFallbackCount = 0;
let stopExportBus: (() => void) | null = null;
let stopRunBus: (() => void) | null = null;
let stopRetiredBus: (() => void) | null = null;
let listenEpoch = 0;
let retiredEpoch = 0;
let clearEpoch = 0;

const emitChange = () => { for (const fn of [...listeners]) fn(); };

export const subscribeExportActivity = (cb: () => void) => {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
};

export const getProjectExportActivity = (projectId: string) => byProject.get(projectId) ?? null;
export const hasActiveProjectRun = (projectId: string) => (liveRunsByProject.get(projectId)?.size ?? 0) > 0;

export function setProjectActivity(projectId: string, next: ProjectExportActivity | null): void {
  if (!next) {
    const prev = byProject.get(projectId);
    if (prev) jobToProject.delete(prev.jobId);
    byProject.delete(projectId);
    emitChange();
    return;
  }
  if (!byProject.has(projectId) && byProject.size >= MAX_TRACKED_PROJECTS) {
    for (const [key, item] of byProject) {
      if (item.state === 'done' || item.state === 'failed' || item.state === 'cancelled') {
        jobToProject.delete(item.jobId);
        byProject.delete(key);
        break;
      }
    }
  }
  byProject.set(projectId, next);
  jobToProject.set(next.jobId, projectId);
  emitChange();
}

function handleExportEvent(ev: StudioExportEvent): void {
  const projectId = ev.projectId ?? ev.output?.projectId ?? jobToProject.get(ev.jobId);
  if (!projectId) return;
  const prior = byProject.get(projectId);
  if (ev.state === 'cancelled') recordCancelledJob(ev.jobId);
  if (prior && prior.jobId !== ev.jobId && ev.state === 'cancelled') return;
  if (ev.state === 'cancelled') { setProjectActivity(projectId, null); return; }
  setProjectActivity(projectId, {
    jobId: ev.jobId,
    projectId,
    state: ev.state,
    pct: ev.pct,
    startedPlanHash: prior?.jobId === ev.jobId ? prior.startedPlanHash : null,
    ...(ev.error ? { error: ev.error } : {}),
    ...(ev.output ? { output: ev.output } : {}),
    seen: false,
  });
}

function handleRunEvent(ev: EventPayloadMap['studio://run']): void {
  if (!ev.projectId || !ev.runId) return;
  if (ev.phase === 'running' || ev.phase === 'starting') {
    let runs = liveRunsByProject.get(ev.projectId);
    if (!runs) {
      if (liveRunsByProject.size >= MAX_TRACKED_PROJECTS) {
        const oldest = liveRunsByProject.keys().next().value;
        if (oldest !== undefined) liveRunsByProject.delete(oldest);
      }
      runs = new Set();
      liveRunsByProject.set(ev.projectId, runs);
    }
    if (!runs.has(ev.runId)) { runs.add(ev.runId); emitChange(); }
    return;
  }
  const runs = liveRunsByProject.get(ev.projectId);
  if (runs?.delete(ev.runId)) {
    if (runs.size === 0) liveRunsByProject.delete(ev.projectId);
    emitChange();
  }
}

export function clearAllExportActivity(): void {
  clearEpoch += 1;
  reconcilingJobs.clear(); cancelledJobs.clear();
  const hadAny = byProject.size > 0 || jobToProject.size > 0 || liveRunsByProject.size > 0;
  byProject.clear(); jobToProject.clear(); liveRunsByProject.clear();
  if (hadAny) emitChange();
}

export function reconcileProjectExportStatus(projectId: string): void {
  const cur = byProject.get(projectId);
  if (!cur || !isActiveExportState(cur.state) || reconcilingJobs.has(cur.jobId)) return;
  const epoch = clearEpoch;
  const jobId = cur.jobId;
  reconcilingJobs.add(jobId);
  void studioExportStatus({ job_id: jobId }).then(
    (res) => {
      reconcilingJobs.delete(jobId);
      if (clearEpoch !== epoch) return;
      const latest = byProject.get(projectId);
      if (!latest || latest.jobId !== jobId || !isActiveExportState(latest.state)) return;
      if (res.state === 'cancelled') { recordCancelledJob(jobId); setProjectActivity(projectId, null); return; }
      setProjectActivity(projectId, {
        ...latest, state: res.state, pct: res.pct,
        ...(res.error ? { error: res.error } : {}),
        ...(res.output ? { output: res.output } : {}),
      });
    },
    (err: unknown) => {
      reconcilingJobs.delete(jobId);
      if (clearEpoch === epoch && err && typeof err === 'object' && 'code' in err && (err as { code: unknown }).code === 'not_found') {
        const latest = byProject.get(projectId);
        if (latest?.jobId === jobId && isActiveExportState(latest.state)) setProjectActivity(projectId, null);
      }
    },
  );
}

export function retainExportActivityBus(hasWorkspaceOwner: boolean): () => void {
  if (++subscriberCount === 1) {
    const epoch = ++listenEpoch;
    void on('studio://export', handleExportEvent).then((s) => (subscriberCount > 0 && listenEpoch === epoch ? (stopExportBus = s) : s()), () => {});
    void on('studio://run', handleRunEvent).then((s) => (subscriberCount > 0 && listenEpoch === epoch ? (stopRunBus = s) : s()), () => {});
  }
  if (!hasWorkspaceOwner && ++retiredFallbackCount === 1) {
    const rEpoch = ++retiredEpoch;
    void on('studio://retired', clearAllExportActivity).then((s) => (retiredFallbackCount > 0 && retiredEpoch === rEpoch ? (stopRetiredBus = s) : s()), () => {});
  }
  return () => {
    if ((subscriberCount = Math.max(0, subscriberCount - 1)) === 0) {
      listenEpoch += 1;
      stopExportBus?.(); stopExportBus = null;
      stopRunBus?.(); stopRunBus = null;
    }
    if (!hasWorkspaceOwner && (retiredFallbackCount = Math.max(0, retiredFallbackCount - 1)) === 0) {
      retiredEpoch += 1;
      stopRetiredBus?.(); stopRetiredBus = null;
    }
  };
}

export function resetExportActivityBusForTests(): void {
  listenEpoch += 1; retiredEpoch += 1; clearEpoch += 1;
  stopExportBus?.(); stopExportBus = null;
  stopRunBus?.(); stopRunBus = null;
  stopRetiredBus?.(); stopRetiredBus = null;
  subscriberCount = 0; retiredFallbackCount = 0;
  reconcilingJobs.clear(); cancelledJobs.clear(); byProject.clear(); jobToProject.clear(); liveRunsByProject.clear(); listeners.clear();
}
