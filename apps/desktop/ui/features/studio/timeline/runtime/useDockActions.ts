import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, Fps, MotionClip, MotionScene, Timeline, Track } from 'exec-video/model';
import { showErrorToast } from '../../../../components/toast.js';
import { studioGenerateAudio, studioMediaTranscribe } from '../../../../platform/tauri/studio/generation.js';
import { requestTimelineAudioTarget } from '../../composer/model/audio-target.js';
import type { TrackAudioAction } from '../components/TrackHeader.js';
import { resolveFailedAudioRetry } from '../model/generated-audio-placement.js';
import { rememberTimelineState, type TimelineUiMode } from '../model/timeline-state.js';
import { clampZoom } from '../model/zoom.js';
import type { PlayheadControl } from './usePlayhead.js';

export interface UseDockActionsArgs {
  readonly projectId: string;
  readonly clientId: string;
  readonly project: ProjectDoc;
  readonly timeline: Timeline;
  readonly fps: Fps;
  readonly durationF: number;
  readonly viewportWidthPx: number;
  readonly effectiveMode: TimelineUiMode;
  readonly surfaceVisible: boolean;
  readonly poppedOut: boolean;
  readonly editorMediaAccess?: 'read' | 'write' | undefined;
  readonly playhead: PlayheadControl;
  readonly sceneLocation: { projectId: string; clipId: string; frame: number } | null;
  readonly setSceneLocation: (next: { projectId: string; clipId: string; frame: number } | null) => void;
  readonly dockRef: RefObject<HTMLElement | null>;
  readonly setMode: (next: TimelineUiMode) => void;
  readonly setPxPerFrame: (updater: (prev: number) => number) => void;
  readonly setSnap: (updater: (prev: boolean) => boolean) => void;
  readonly setRipple: (updater: (prev: boolean) => boolean) => void;
  readonly selectClip: (id: string, additive: boolean) => void;
  readonly clearClipMenu: () => void;
  readonly dispatchOps: (ops: readonly { op: 'remove'; id: string; ripple?: boolean }[]) => Promise<unknown>;
  readonly onImportMedia?: ((args?: { trackId?: string; startFrame?: number }) => void) | undefined;
  readonly onFocusPrompt?: (() => void) | undefined;
}

export function useDockActions(args: UseDockActionsArgs) {
  const {
    projectId, clientId, project, timeline, fps, durationF, viewportWidthPx, effectiveMode, surfaceVisible,
    poppedOut, editorMediaAccess, playhead, sceneLocation, setSceneLocation, dockRef, setMode, setPxPerFrame, setSnap, setRipple,
    selectClip, clearClipMenu, dispatchOps, onImportMedia, onFocusPrompt,
  } = args;

  const focusClipRef = useRef<string | null>(null);
  const sceneClipId = sceneLocation?.projectId === projectId ? sceneLocation.clipId : undefined;
  const sceneClip = timeline.clips.find((clip): clip is MotionClip & { scene: MotionScene } =>
    clip.id === sceneClipId && clip.type === 'motion' && Boolean(clip.scene));

  const openScene = useCallback((clip: MotionClip) => {
    if (!editorMediaAccess || !surfaceVisible || poppedOut || !clip.scene) return;
    const relative = playhead.frame - clip.start;
    const frame = relative >= 0 && relative < clip.dur ? relative : 0;
    playhead.pause();
    playhead.setScrubbing(false);
    selectClip(clip.id, false);
    clearClipMenu();
    focusClipRef.current = clip.id;
    rememberTimelineState(projectId, { sceneClipId: clip.id, sceneFrame: frame });
    setSceneLocation({ projectId, clipId: clip.id, frame });
  }, [clearClipMenu, editorMediaAccess, playhead, poppedOut, projectId, selectClip, surfaceVisible]);

  const closeScene = useCallback(() => {
    rememberTimelineState(projectId, { sceneClipId: null, sceneFrame: 0 });
    setSceneLocation(null);
  }, [projectId]);

  useEffect(() => {
    if (sceneClip) return;
    if (sceneLocation) {
      rememberTimelineState(projectId, { sceneClipId: null, sceneFrame: 0 });
      setSceneLocation(null);
      return;
    }
    const id = focusClipRef.current;
    focusClipRef.current = null;
    if (id && surfaceVisible) {
      dockRef.current?.querySelector<HTMLElement>(`[data-clip-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    }
  }, [dockRef, projectId, sceneClip, sceneLocation, setSceneLocation, surfaceVisible]);

  const handleZoomStep = useCallback((f: number) => setPxPerFrame((prev) => {
    const next = clampZoom(prev * f);
    rememberTimelineState(projectId, { pxPerFrame: next });
    return next;
  }), [projectId, setPxPerFrame]);
  const handleZoomSet = useCallback((next: number) => {
    const z = clampZoom(next);
    setPxPerFrame(() => z);
    rememberTimelineState(projectId, { pxPerFrame: z });
  }, [projectId, setPxPerFrame]);
  const handleZoomFit = useCallback(() => {
    const next = clampZoom((viewportWidthPx - 48) / Math.max(fps * 5, durationF));
    setPxPerFrame(() => next);
    rememberTimelineState(projectId, { pxPerFrame: next });
  }, [durationF, fps, projectId, setPxPerFrame, viewportWidthPx]);
  const toggleSnap = useCallback(() => setSnap((p) => { rememberTimelineState(projectId, { snap: !p }); return !p; }), [projectId, setSnap]);
  const toggleRipple = useCallback(() => setRipple((p) => { rememberTimelineState(projectId, { ripple: !p }); return !p; }), [projectId, setRipple]);

  const handleTrackAudioAction = useCallback((track: Track, action: TrackAudioAction) => {
    if (action === 'import') { onImportMedia?.({ trackId: track.id, startFrame: playhead.frame }); return; }
    if (effectiveMode === 'expanded') setMode('dock');
    requestTimelineAudioTarget({ projectId, kind: action, trackId: track.id, trackName: track.name, startFrame: playhead.frame });
    onFocusPrompt?.();
  }, [effectiveMode, onFocusPrompt, onImportMedia, playhead.frame, projectId, setMode]);

  const handleEmptyAudio = useCallback((kind: 'music' | 'voice') => {
    if (effectiveMode === 'expanded') setMode('dock');
    requestTimelineAudioTarget({ projectId, kind, startFrame: playhead.frame });
    onFocusPrompt?.();
  }, [effectiveMode, onFocusPrompt, playhead.frame, projectId, setMode]);

  const handleTranscribeClip = useCallback((clip: Clip) => {
    void studioMediaTranscribe({ project_id: projectId, client_id: clientId, request: { kind: 'transcribe', clip: clip.id, to_captions: true } }).catch(() => {
      showErrorToast("Couldn't start caption transcription. Try again.", 'timeline:transcribe');
    });
  }, [clientId, projectId]);

  const handleRetryAudioClip = useCallback((clip: Clip) => {
    const plan = resolveFailedAudioRetry(project, timeline, clip);
    if (!plan) return;
    if ('retryOf' in plan) {
      void studioGenerateAudio({ project_id: projectId, client_id: clientId, retry_of: plan.retryOf }).catch(() => {
        showErrorToast("Couldn't restart audio generation. Try again.", 'timeline:retry-audio');
      });
      return;
    }
    void dispatchOps([{ op: 'remove', id: plan.cleanupClipId, ripple: false }]).then(() =>
      studioGenerateAudio({ project_id: projectId, client_id: clientId, request: plan.request }),
    ).catch(() => {
      showErrorToast("Couldn't restart audio generation. Try again.", 'timeline:retry-audio');
    });
  }, [clientId, dispatchOps, project, projectId, timeline]);

  const onSectionDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (sceneClip || target.closest('[data-trim-edge]')) return;
    const clip = timeline.clips.find((item) => item.id === target.closest('[data-clip-id]')?.getAttribute('data-clip-id'));
    if (clip?.type === 'motion') openScene(clip);
  }, [openScene, sceneClip, timeline.clips]);

  const onSectionKeyDownCapture = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (sceneClip || event.key !== 'Enter' || !target.matches('[data-clip-id]')) return;
    const clip = timeline.clips.find((item) => item.id === target.getAttribute('data-clip-id'));
    if (clip?.type === 'motion' && clip.scene && editorMediaAccess && !poppedOut) {
      event.preventDefault();
      event.stopPropagation();
      openScene(clip);
    }
  }, [editorMediaAccess, openScene, poppedOut, sceneClip, timeline.clips]);

  return {
    sceneLocation, sceneClipId, sceneClip, openScene, closeScene, onSectionDoubleClick, onSectionKeyDownCapture,
    handleZoomStep, handleZoomSet, handleZoomFit, toggleSnap, toggleRipple,
    handleTrackAudioAction, handleEmptyAudio, handleTranscribeClip, handleRetryAudioClip,
  };
}
