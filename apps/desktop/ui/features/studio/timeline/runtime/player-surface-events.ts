import { useEffect, useRef, type RefObject } from 'react';
import { createSurfaceVisibilityController, type SurfaceVisibilityController } from '@exec-studio/input/surface/suspension';
import type { Fps } from 'exec-video/model';
import type { HyperframesPlayerElement, PlayerHandle } from './usePlayerHandle.js';

export interface PlayerSurfaceEvents {
  onPlayerSeconds?: ((seconds: number) => void) | undefined;
  onPlayerEnded?: (() => void) | undefined;
  onPlaybackError?: (() => void) | undefined;
  onBufferingChange?: ((buffering: boolean) => void) | undefined;
}

export function bindPlayerSurfaceEvents(
  el: HyperframesPlayerElement, fps: Fps, callbacks: () => PlayerSurfaceEvents, onCompositionReady: () => void,
): () => void {
  const onTimeUpdate = (event: Event) => {
    const t = (event as CustomEvent<{ currentTime?: number }>).detail?.currentTime;
    if (typeof t === 'number') callbacks().onPlayerSeconds?.(t);
  };
  const onEnded = () => callbacks().onPlayerEnded?.();
  const onError = () => callbacks().onPlaybackError?.();
  const onWaiting = () => callbacks().onBufferingChange?.(true);
  const onCanPlay = () => callbacks().onBufferingChange?.(false);
  const onReady = () => {
    const win = el.iframeElement?.contentWindow ?? el.querySelector('iframe')?.contentWindow;
    try {
      win?.postMessage({ source: 'hf-parent', type: 'control', action: 'set-web-audio-media-disabled', disabled: true, protocolVersion: 1, capabilities: ['seconds-time'], fps: { numerator: fps, denominator: 1 } }, '*');
    } catch {}
    callbacks().onBufferingChange?.(false);
    onCompositionReady();
  };
  el.addEventListener('timeupdate', onTimeUpdate);
  el.addEventListener('ended', onEnded);
  el.addEventListener('ready', onReady);
  el.addEventListener('error', onError);
  el.addEventListener('waiting', onWaiting, true);
  el.addEventListener('canplay', onCanPlay, true);
  el.addEventListener('playing', onCanPlay, true);
  return () => {
    el.removeEventListener('timeupdate', onTimeUpdate);
    el.removeEventListener('ended', onEnded);
    el.removeEventListener('ready', onReady);
    el.removeEventListener('error', onError);
    el.removeEventListener('waiting', onWaiting, true);
    el.removeEventListener('canplay', onCanPlay, true);
    el.removeEventListener('playing', onCanPlay, true);
  };
}

export function usePlayerVisibility(args: {
  readonly surfaceVisible: boolean;
  readonly fps: Fps;
  readonly handle: PlayerHandle;
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly destroyedRef: RefObject<boolean>;
  readonly releasedRef: RefObject<boolean>;
  readonly lastSyncedFrameRef: RefObject<number>;
  readonly onHidePause: () => void;
  readonly onUnhide: () => void;
  readonly onInactiveRelease: () => void;
}) {
  const visibilityRef = useRef<SurfaceVisibilityController | null>(null);
  const callbacksRef = useRef(args);
  callbacksRef.current = args;
  useEffect(() => {
    const controller = createSurfaceVisibilityController({
      initialVisible: callbacksRef.current.surfaceVisible,
      getDocument: () => callbacksRef.current.hostRef.current?.ownerDocument ?? null,
      isDestroyed: () => callbacksRef.current.destroyedRef.current,
      isSuspended: () => callbacksRef.current.releasedRef.current,
      onHide: () => {
        callbacksRef.current.onHidePause();
        args.handle.syncPlayback(false, callbacksRef.current.lastSyncedFrameRef.current / args.fps);
      },
      onUnhide: () => callbacksRef.current.onUnhide(),
      onInactiveTimeout: () => {
        callbacksRef.current.onInactiveRelease();
        args.handle.releaseDecoders('hidden');
      },
    });
    visibilityRef.current = controller;
    return () => { visibilityRef.current = null; controller.destroy(); };
  }, [args.fps, args.handle]);
  useEffect(() => { visibilityRef.current?.setVisible(args.surfaceVisible); }, [args.surfaceVisible]);
  return visibilityRef;
}
