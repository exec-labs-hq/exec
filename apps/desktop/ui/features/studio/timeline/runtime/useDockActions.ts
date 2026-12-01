import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, Fps, MotionClip, Timeline, Track } from 'exec-video/model';
import { showErrorToast } from '../../../../components/toast.js';
import { studioGenerateAudio, studioMediaTranscribe } from '../../../../platform/tauri/studio/generation.js';
import { requestTimelineAudioTarget } from '../../composer/model/audio-target.js';
import type { TrackAudioAction } from '../components/TrackHeader.js';
import { resolveFailedAudioRetry } from '../model/generated-audio-placement.js';
import { canOpenComposition, sourceFrameForPlacement } from '../model/imported-composition.js';
import type { SceneLocation } from './useDockViewState.js';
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
  readonly sceneLocation: SceneLocation | null;
  readonly setSceneLocation: (next: SceneLocation | null) => void;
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

  const focusClipRef = useRef<{ projectId: string; clipId: string } | null>(null);
  const sceneClipId = sceneLocation?.projectId === projectId ? sceneLocation.clipId : undefined;
  const sceneClip = editorMediaAccess
    ? timeline.clips.find((clip): clip is MotionClip => clip.id === sceneClipId && canOpenComposition(clip))
    : undefined;

  const openScene = useCallback((clip: MotionClip) => {
    if (!editorMediaAccess || !surfaceVisible || poppedOut || !canOpenComposition(clip)) return;
    const relative = playhead.frame - clip.start;
    const localFrame = relative >= 0 && relative < clip.dur ? relative : 0;
    const frame = clip.scene ? localFrame : sourceFrameForPlacement(clip, fps, localFrame);
    playhead.pause();
    playhead.setScrubbing(false);
    selectClip(clip.id, false);
    clearClipMenu();
    focusClipRef.current = { projectId, clipId: clip.id };
    rememberTimelineState(projectId, { sceneClipId: clip.id, sceneFrame: frame });
    setSceneLocation({ projectId, clipId: clip.id, frame });
  }, [clearClipMenu, editorMediaAccess, fps, playhead, poppedOut, projectId, selectClip, surfaceVisible]);

  const closeScene = useCallback(() => {
    rememberTimelineState(projectId, { sceneClipId: null, sceneFrame: 0 });
    setSceneLocation(null);
  }, [projectId]);

  useEffect(() => {
    if (sceneClip) return;
    if (sceneLocation?.projectId === projectId) {
      rememberTimelineState(projectId, { sceneClipId: null, sceneFrame: 0 });
      setSceneLocation(null);
      return;
    }
    const previous = focusClipRef.current;
    focusClipRef.current = null;
    if (previous?.projectId === projectId && surfaceVisible) {
      dockRef.current?.querySelector<HTMLElement>(`[data-clip-id="${CSS.escape(previous.clipId)}"]`)?.focus({ preventScroll: true });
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
    void studioMediaTranscribe({ project_id: projectId, client_id: clientId, request: { kind: 'transcribe', clip: clip.id, to_captions: true } }).catch((err: unknown) => {
      const unconfigured = typeof err === 'object' && err !== null && 'code' in err && err.code === 'generation_not_configured';
      showErrorToast(
        unconfigured
          ? 'Caption transcription requires an OpenRouter API key. Configure it in Settings > General.'
          : "Couldn't start caption transcription. Try again.",
        'timeline:transcribe',
      );
    });
  }, [clientId, projectId]);

  const handleRetryAudioClip = useCallback((clip: Clip) => {
    const plan = resolveFailedAudioRetry(project, timeline, clip);
    if (!plan) return;
    const notifyFailure = (err: unknown) => {
      const unconfigured = typeof err === 'object' && err !== null && 'code' in err && err.code === 'generation_not_configured';
      showErrorToast(
        unconfigured
          ? 'Audio generation requires an OpenRouter API key. Configure it in Settings > General.'
          : "Couldn't restart audio generation. Try again.",
        'timeline:retry-audio',
      );
    };
    if ('retryOf' in plan) {
      void studioGenerateAudio({ project_id: projectId, client_id: clientId, retry_of: plan.retryOf }).catch(notifyFailure);
      return;
    }
    void dispatchOps([{ op: 'remove', id: plan.cleanupClipId, ripple: false }]).then(() =>
      studioGenerateAudio({ project_id: projectId, client_id: clientId, request: plan.request }),
    ).catch(notifyFailure);
  }, [clientId, dispatchOps, project, projectId, timeline]);

  const onSectionDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (sceneClip || target.closest('[data-trim-edge]')) return;
    const clip = timeline.clips.find((item) => item.id === target.closest('[data-clip-id]')?.getAttribute('data-clip-id'));
    if (clip && canOpenComposition(clip)) openScene(clip);
  }, [openScene, sceneClip, timeline.clips]);

  const onSectionKeyDownCapture = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (sceneClip || event.key !== 'Enter' || !target.matches('[data-clip-id]')) return;
    const clip = timeline.clips.find((item) => item.id === target.getAttribute('data-clip-id'));
    if (clip && canOpenComposition(clip) && editorMediaAccess && !poppedOut) {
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
