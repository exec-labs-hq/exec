import { useCallback, useEffect, useRef, useState } from 'react';
import { showInfoToast } from '../../../components/toast.js';
import { isServiceError } from '../../../platform/tauri/client.js';
import { GENERIC_FAILURE_MESSAGE } from '../../../platform/tauri/operations.js';
import { pickFolder } from '../../../platform/tauri/projects/picker.js';
import { importMotionFolder, inspectMotionFolder, type MotionGuide, type MotionImportPlan } from '../../../platform/tauri/studio/motion-import.js';

export type MotionImportPhase = 'idle' | 'picking' | 'inspecting' | 'review' | 'importing';

export interface MotionImportReviewState {
  readonly threadId: string; readonly folder: string; readonly requestId: string;
  /** Null while importing a rendered clip straight from a typed failure. */
  readonly plan: MotionImportPlan | null;
  readonly renderedClip?: string | undefined;
}
export interface MotionImportErrorView {
  readonly title: string; readonly description: string; readonly actionLabel: string;
  readonly retryFolder?: string | undefined; readonly secondaryLabel?: string | undefined;
  /** Set when the host found a rendered video that can stand in for the unsupported composition. */
  readonly renderedClip?: string | undefined;
}

export interface UseMotionImportOptions {
  getThreadId: () => string | null;
  canStart?: () => boolean;
  /** Captures a guard at flow start to verify session/thread/account did not switch. */
  captureGuard?: () => () => boolean;
  openProject: (slug: string, projectId: string, isCurrent: () => boolean, threadId: string) => Promise<string | null>;
  onPickerCancelled?: () => void;
}

export interface MotionImportFlow {
  readonly phase: MotionImportPhase;
  readonly busy: boolean;
  readonly review: MotionImportReviewState | null;
  readonly guide: MotionGuide | null;
  readonly error: MotionImportErrorView | null;
  readonly start: (retryFolder?: string) => Promise<void>;
  readonly confirmImport: () => Promise<void>;
  readonly importRendered: () => Promise<void>;
  readonly cancel: () => void;
  readonly dismissGuide: () => void;
  readonly dismissError: () => void;
}

const FORBIDDEN_JARGON = /\b(sidecar|local service|handshake|transport|rejected|bridge|ipc|sigkill|sigterm|writeacceptance|native process|host unresponsive)\b/i;
const PATH_LEAK = /(?:^|[\s:'"(])(?:\/|~\/)[^\s]*|[A-Za-z]:[\\/]|file:\/\//i;

function safeImportDetail(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\p{Cc}/gu, ' ').replace(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`, 'g'), '-').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned === GENERIC_FAILURE_MESSAGE || cleaned === '[object Object]') return fallback;
  if (cleaned.includes('\\') || PATH_LEAK.test(cleaned) || FORBIDDEN_JARGON.test(cleaned)) return fallback;
  const chars = [...cleaned];
  return chars.length <= 220 ? cleaned : `${chars.slice(0, 217).join('').trimEnd()}...`;
}

const retryError = (title: string, description: string, folder?: string): MotionImportErrorView => ({
  title, description, actionLabel: 'Try again', retryFolder: folder,
  secondaryLabel: folder ? 'Choose another folder' : undefined,
});

export function motionImportError(cause: unknown, folder?: string): MotionImportErrorView {
  const code = isServiceError(cause) ? cause.code : undefined;
  const msg = isServiceError(cause) ? cause.message : undefined;
  switch (code) {
    case 'motion_import_missing_asset':
      return { title: 'Missing project file', description: safeImportDetail(msg, 'A file referenced by this motion project is missing.'), actionLabel: 'Locate file' };
    case 'motion_import_cycle':
      return { title: 'Circular scene reference', description: safeImportDetail(msg, 'Two scenes in this project reference each other.'), actionLabel: 'Choose another folder' };
    case 'motion_import_stale_source':
      return retryError('Folder changed during import', 'Files in this folder changed before import finished. Review it again.', folder);
    case 'motion_import_unsupported':
    case 'motion_import_scene_count':
      return { title: 'Unsupported motion project', description: safeImportDetail(msg, 'Choose a saved Exec project, an HTML motion project with local assets, or a motion.md guide package.'), actionLabel: 'Choose another folder' };
    case 'motion_import_missing':
      return { title: 'No motion project in this folder', description: 'Choose a saved .exec-motion folder, an index.html project, or a motion.md guide package.', actionLabel: 'Choose another folder' };
    case 'motion_import_invalid':
      return { title: 'Invalid motion project', description: safeImportDetail(msg, 'This project or guide has invalid markup, timing, or assets. Fix the files or choose another folder.'), actionLabel: 'Choose another folder' };
    case 'busy':
      return retryError('Import is busy', 'Another motion import is finishing. Try again in a moment.', folder);
    case 'timeout':
      return retryError('Import took too long', 'Try again or choose a smaller project.', folder);
    case 'host_unresponsive':
    case 'unavailable':
      return retryError("Couldn't import motion", 'The video editor was temporarily unavailable. Try importing the folder again.', folder);
    default:
      return retryError("Couldn't import motion", 'Check that the project files are readable, then try again.', folder);
  }
}

/** Failures where the native call may still have saved a project, so a retry must reuse its request ID. */
const isDefinitiveFailure = (cause: unknown): boolean => isServiceError(cause) && cause.code.startsWith('motion_import_');
const newRequestId = (token: number): string => globalThis.crypto?.randomUUID?.() ?? `motion-${Date.now()}-${token}`;
const withRendered = (view: MotionImportErrorView, renderedClip: string | undefined): MotionImportErrorView =>
  renderedClip ? { ...view, renderedClip } : view;

interface PendingRequest { readonly key: string; readonly requestId: string }
interface RenderedTarget { readonly threadId: string; readonly folder: string; readonly relativePath: string }

/** Shared preflight-inspect -> review -> import flow usable from Editor toolbar and Workspace New menu. */
export function useMotionImport(options: UseMotionImportOptions): MotionImportFlow {
  const [phase, setPhase] = useState<MotionImportPhase>('idle');
  const [review, setReview] = useState<MotionImportReviewState | null>(null);
  const [guide, setGuide] = useState<MotionGuide | null>(null);
  const [error, setError] = useState<MotionImportErrorView | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const stateRef = useRef({
    mounted: true, run: 0, phase: 'idle' as MotionImportPhase,
    review: null as MotionImportReviewState | null, guard: null as (() => boolean) | null,
    pending: null as PendingRequest | null, rendered: null as RenderedTarget | null,
    detached: new Set<number>(),
  });

  const setFlow = useCallback((nextPhase: MotionImportPhase, nextReview: MotionImportReviewState | null) => {
    stateRef.current.phase = nextPhase;
    stateRef.current.review = nextReview;
    setPhase(nextPhase);
    setReview(nextReview);
  }, []);

  useEffect(() => {
    stateRef.current.mounted = true;
    return () => {
      stateRef.current = { mounted: false, run: stateRef.current.run + 1, phase: 'idle', review: null, guard: null, pending: null, rendered: null, detached: new Set<number>() };
    };
  }, []);

  const cancel = useCallback(() => {
    // An accepted import keeps running natively, so its result is still reported once without opening it.
    if (stateRef.current.phase === 'importing') stateRef.current.detached.add(stateRef.current.run);
    stateRef.current.run += 1;
    stateRef.current.guard = null;
    stateRef.current.rendered = null;
    setFlow('idle', null);
    setError(null);
  }, [setFlow]);

  /** Unresolved retries reuse the native request ID for the same folder and mode. */
  const requestIdFor = useCallback((key: string, token: number): string => {
    const pending = stateRef.current.pending;
    if (pending?.key === key) return pending.requestId;
    const requestId = newRequestId(token);
    stateRef.current.pending = { key, requestId };
    return requestId;
  }, []);

  /** Shows a typed failure and remembers any rendered fallback so the toast can offer it. */
  const failWith = useCallback((cause: unknown, folder: string | undefined, threadId: string, renderedPath?: string) => {
    stateRef.current.rendered = renderedPath && folder ? { threadId, folder, relativePath: renderedPath } : null;
    setFlow('idle', null);
    setError(withRendered(motionImportError(cause, folder), renderedPath));
  }, [setFlow]);

  const start = useCallback(async (retryFolder?: string) => {
    const cur = stateRef.current;
    if (cur.phase === 'picking' || cur.phase === 'inspecting' || cur.phase === 'importing') return;
    const threadId = optionsRef.current.getThreadId();
    if (!threadId || optionsRef.current.canStart?.() === false) return;
    const guard = optionsRef.current.captureGuard?.() ?? (() => true);
    if (!guard()) return;

    const token = ++cur.run;
    cur.guard = guard;
    cur.rendered = null;
    const superseded = () => !stateRef.current.mounted || stateRef.current.run !== token;
    // A guard that fails on the current run must still release the busy phase.
    const settleStale = () => { if (!superseded() && !guard()) { setFlow('idle', null); return true; } return false; };
    setError(null);
    setGuide(null);
    let folder: string | null | undefined = retryFolder;
    try {
      if (!folder) {
        setFlow('picking', null);
        folder = await pickFolder('Import motion folder');
        if (!folder) {
          if (!superseded()) { setFlow('idle', null); optionsRef.current.onPickerCancelled?.(); }
          return;
        }
      }
      if (superseded() || settleStale()) return;
      setFlow('inspecting', null);
      const inspected = await inspectMotionFolder(threadId, folder);
      if (superseded() || settleStale()) return;
      if (inspected.kind === 'guide') { setFlow('idle', null); setGuide(inspected.guide); return; }
      if (inspected.kind === 'error') { failWith(inspected.error, folder, threadId, inspected.renderedFallback.relativePath); return; }
      const requestId = requestIdFor(`plan\0${threadId}\0${folder}\0${inspected.plan.snapshotHash}`, token);
      setFlow('review', { threadId, folder, plan: inspected.plan, requestId });
    } catch (cause) {
      if (superseded() || settleStale()) return;
      failWith(cause, folder ?? undefined, threadId);
    }
  }, [failWith, requestIdFor, setFlow]);

  const runImport = useCallback(async (current: MotionImportReviewState) => {
    const checkGuard = stateRef.current.guard ?? (() => true);
    if (!checkGuard() || optionsRef.current.getThreadId() !== current.threadId) { cancel(); return; }
    const token = ++stateRef.current.run;
    const superseded = () => !stateRef.current.mounted || stateRef.current.run !== token;
    const isActive = () => !superseded() && checkGuard();
    const reportSaved = () => showInfoToast('Motion imported. Find it in Saved videos.', 'editor:motion-import-saved');
    const clearPending = () => {
      if (stateRef.current.pending?.requestId === current.requestId) stateRef.current.pending = null;
    };
    setFlow('importing', current);
    setError(null);
    try {
      const result = await importMotionFolder(current.threadId, current.folder, {
        requestId: current.requestId,
        ...(current.renderedClip ? { renderedClip: current.renderedClip } : { expectedSnapshotHash: current.plan?.snapshotHash }),
      });
      if (!stateRef.current.mounted) return;
      if (stateRef.current.detached.delete(token)) {
        if (result.kind === 'project') { clearPending(); reportSaved(); }
        return;
      }
      if (superseded()) return;
      clearPending();
      if (!checkGuard()) { setFlow('idle', null); return; }
      if (result.kind === 'error') {
        failWith(result.error, current.folder, current.threadId, current.renderedClip ? undefined : result.renderedFallback.relativePath);
        return;
      }
      if (result.kind === 'guide') { setFlow('idle', null); setGuide(result.guide); return; }
      // Stay busy until the saved project is placed so an overlapping launch cannot hide the result.
      const opened = await optionsRef.current.openProject(result.slug, result.projectId, isActive, current.threadId).catch(() => null);
      const detached = stateRef.current.detached.delete(token);
      if (!opened && stateRef.current.mounted && (detached || isActive())) reportSaved();
      if (!superseded()) setFlow('idle', null);
    } catch (cause) {
      stateRef.current.detached.delete(token);
      if (superseded()) return;
      const definitive = isDefinitiveFailure(cause);
      if (definitive) clearPending();
      if (!checkGuard()) { setFlow('idle', null); return; }
      // An unresolved rendered import stays retryable with the same request ID.
      failWith(cause, current.folder, current.threadId, current.renderedClip && !definitive ? current.renderedClip : undefined);
    }
  }, [cancel, failWith, setFlow]);

  const confirmImport = useCallback(async () => {
    const { review: current, phase: activePhase } = stateRef.current;
    if (!current || activePhase !== 'review') return;
    await runImport(current);
  }, [runImport]);

  /** Imports the host-found rendered video, from the review plan or from a typed failure. */
  const importRendered = useCallback(async () => {
    const cur = stateRef.current;
    if (cur.phase !== 'idle' && cur.phase !== 'review') return;
    const relativePath = cur.phase === 'review' ? cur.review?.plan?.renderedFallback?.relativePath : cur.rendered?.relativePath;
    const folder = cur.phase === 'review' ? cur.review?.folder : cur.rendered?.folder;
    const threadId = cur.phase === 'review' ? cur.review?.threadId : cur.rendered?.threadId;
    if (!relativePath || !folder || !threadId || optionsRef.current.getThreadId() !== threadId) return;
    const requestId = requestIdFor(`rendered\0${threadId}\0${folder}\0${relativePath}`, cur.run + 1);
    if (cur.phase === 'idle') {
      cur.guard = optionsRef.current.captureGuard?.() ?? (() => true);
      setError(null);
    }
    await runImport({ threadId, folder, plan: cur.review?.plan ?? null, requestId, renderedClip: relativePath });
  }, [requestIdFor, runImport]);

  return {
    phase, busy: phase !== 'idle', review, guide, error, start, confirmImport, importRendered, cancel,
    dismissGuide: useCallback(() => setGuide(null), []),
    dismissError: useCallback(() => setError(null), []),
  };
}
