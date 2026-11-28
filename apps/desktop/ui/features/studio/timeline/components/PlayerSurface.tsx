import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import type { Fps } from 'exec-video/model';
import { bindPlayerSurfaceEvents, usePlayerFrameMessages, usePlayerVisibility } from '../runtime/player-surface-events.js';
import { useIdleRelease } from '../runtime/useIdleRelease.js';
import {
  buildPlayerSrcdoc, holdsDecoders, loadPlayerVendorScript, resetPlayerScriptLoaderForTests,
  usePlayerHandle, type DecoderReleaseReason, type HyperframesPlayerElement,
} from '../runtime/usePlayerHandle.js';

export { loadPlayerVendorScript, resetPlayerScriptLoaderForTests };

let renderSequence = 0;

export interface PlayerSurfaceProps {
  readonly html: string | null;
  readonly planHash: string;
  readonly playing: boolean;
  readonly frame: number;
  readonly fps: Fps;
  readonly muted: boolean;
  readonly preparingPreview?: boolean | undefined;
  readonly retryMotionPreview?: (() => void) | undefined;
  readonly surfaceVisible?: boolean;
  readonly interactivePreview?: boolean;
  readonly onPlaybackError?: () => void;
  readonly onReadyChange?: (ready: boolean) => void;
  readonly ensureScriptLoaded?: () => Promise<void>;
  readonly onPlayerSeconds?: (seconds: number) => void;
  readonly onPlayerEnded?: () => void;
  readonly onDecodersReleased?: (reason: DecoderReleaseReason) => void;
}

export default function PlayerSurface({
  html, playing, frame, fps, muted, preparingPreview = false, retryMotionPreview, surfaceVisible = true,
  ensureScriptLoaded, onPlayerSeconds, onPlayerEnded, onDecodersReleased, interactivePreview, onPlaybackError, onReadyChange,
}: PlayerSurfaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const elementRef = useRef<HyperframesPlayerElement | null>(null);
  const destroyedRef = useRef(false), releasedRef = useRef(false), wasPlayingRef = useRef(false);
  const awaitingReadyRef = useRef(false), bufferingRef = useRef(false);
  const lastLoadedHtmlRef = useRef<string | null>(null), lastPlannedHtmlRef = useRef<string | null>(null);
  const lastRestoreEpochRef = useRef(0), lastSyncedFrameRef = useRef<number>(frame);
  const [scriptReady, setScriptReady] = useState(() => typeof customElements !== 'undefined' && Boolean(customElements.get('hyperframes-player')));
  const [hasLiveDecoder, setHasLiveDecoder] = useState(false);
  const [restoreEpoch, setRestoreEpoch] = useState(0);
  const renderIdRef = useRef<string | null>(null);
  const [failedScenes, setFailedScenes] = useState(0);
  const forgetRender = useCallback(() => { renderIdRef.current = null; setFailedScenes(0); }, []);

  const handle = usePlayerHandle(onDecodersReleased);
  const reportReady = useCallback(() => { onReadyChange?.(!awaitingReadyRef.current && !bufferingRef.current); }, [onReadyChange]);
  const nextCallbacks = { onPlayerSeconds, onPlayerEnded, onPlaybackError, onBufferingChange: (b: boolean) => { bufferingRef.current = b; reportReady(); } };
  const callbacksRef = useRef(nextCallbacks);
  callbacksRef.current = nextCallbacks;

  useEffect(() => {
    destroyedRef.current = false;
    const loader = ensureScriptLoaded ? ensureScriptLoaded() : loadPlayerVendorScript(hostRef.current?.ownerDocument ?? document);
    let current = true;
    void loader.then(
      () => { if (current) setScriptReady(true); },
      () => { if (current) callbacksRef.current.onPlaybackError?.(); },
    );
    return () => { current = false; destroyedRef.current = true; };
  }, [ensureScriptLoaded]);

  const visibilityRef = usePlayerVisibility({
    surfaceVisible, fps, handle, hostRef, destroyedRef, releasedRef, lastSyncedFrameRef,
    onHidePause: () => { wasPlayingRef.current = false; },
    onUnhide: () => setRestoreEpoch((v) => v + 1),
    onInactiveRelease: () => {
      releasedRef.current = true; awaitingReadyRef.current = false; bufferingRef.current = false;
      wasPlayingRef.current = false; lastLoadedHtmlRef.current = null; setHasLiveDecoder(false); forgetRender(); reportReady();
    },
  });

  useIdleRelease({
    playing: playing && surfaceVisible, hasLiveDecoder,
    onRelease: useCallback(() => {
      if (!html || !holdsDecoders(html)) return;
      releasedRef.current = true; awaitingReadyRef.current = false; wasPlayingRef.current = false;
      lastLoadedHtmlRef.current = null; setHasLiveDecoder(false);
      if (/<video[\s>]/i.test(html)) forgetRender(); // a motion-only frame stays on screen with its status
      handle.releaseDecoders('idle', !/<video[\s>]/i.test(html));
    }, [forgetRender, handle, html]),
  });

  const setPlayerElement = useCallback((el: HyperframesPlayerElement | null) => {
    elementRef.current = el;
    handle.attachElement(el);
    if (!el) return;
    el.setAttribute('sandbox-origin', '');
    const iframe = el.iframeElement ?? el.querySelector('iframe');
    if (iframe) { iframe.sandbox.remove('allow-same-origin'); iframe.sandbox.add('allow-scripts'); }
  }, [handle]);

  useEffect(() => {
    const el = elementRef.current;
    if (!el) return;
    return bindPlayerSurfaceEvents(el, fps, () => awaitingReadyRef.current
      ? { onPlaybackError: callbacksRef.current.onPlaybackError, onBufferingChange: callbacksRef.current.onBufferingChange }
      : callbacksRef.current,
    () => {
      if (!awaitingReadyRef.current || el.ready === false || visibilityRef.current?.isVisible() === false) return;
      awaitingReadyRef.current = false;
      reportReady();
      if (interactivePreview) return;
      const seconds = lastSyncedFrameRef.current / fps;
      if (wasPlayingRef.current) handle.syncPlayback(true, seconds);
      else handle.seekSeconds(seconds);
    });
  }, [fps, handle, interactivePreview, scriptReady]);

  useEffect(() => {
    const el = elementRef.current;
    if (!el) return;
    if (muted) el.setAttribute('muted', ''); else el.removeAttribute('muted');
  }, [muted, scriptReady]);

  useEffect(() => {
    const el = elementRef.current;
    if (!el || !scriptReady || !surfaceVisible) return;
    if (!html) {
      el.removeAttribute('srcdoc');
      awaitingReadyRef.current = false; bufferingRef.current = false; reportReady();
      lastLoadedHtmlRef.current = null; lastPlannedHtmlRef.current = null;
      wasPlayingRef.current = false; setHasLiveDecoder(false); forgetRender();
      return;
    }
    const htmlChanged = lastPlannedHtmlRef.current !== html;
    const unhid = lastRestoreEpochRef.current !== restoreEpoch;
    const frameMoved = lastSyncedFrameRef.current !== frame;
    const shouldWake = !releasedRef.current || playing || frameMoved || htmlChanged || unhid;
    lastPlannedHtmlRef.current = html;
    lastRestoreEpochRef.current = restoreEpoch;

    let justLoaded = false;
    if (lastLoadedHtmlRef.current !== html && shouldWake) {
      const origin = hostRef.current?.ownerDocument?.defaultView?.location?.origin ?? '';
      if (htmlChanged || !renderIdRef.current) { renderIdRef.current = `preview-${++renderSequence}`; setFailedScenes(0); }
      el.setAttribute('srcdoc', buildPlayerSrcdoc(html, origin, renderIdRef.current));
      lastLoadedHtmlRef.current = html; releasedRef.current = false; justLoaded = true; setHasLiveDecoder(true);
    }
    if (!releasedRef.current) {
      if (el.ready === false) {
        awaitingReadyRef.current = true;
        reportReady();
      } else {
        const freshComposition = justLoaded || awaitingReadyRef.current;
        awaitingReadyRef.current = false;
        reportReady();
        const sec = frame / fps;
        if (playing) {
          if (!wasPlayingRef.current || freshComposition) handle.syncPlayback(true, sec);
          else handle.syncWindow(sec);
        } else if (freshComposition && !interactivePreview) handle.seekSeconds(sec);
        else if (wasPlayingRef.current) handle.syncPlayback(false, sec);
        else if (frameMoved) handle.seekSeconds(sec);
      }
      wasPlayingRef.current = playing;
    }
    lastSyncedFrameRef.current = frame;
  }, [html, playing, frame, fps, scriptReady, surfaceVisible, restoreEpoch, handle, interactivePreview, reportReady, forgetRender]);

  usePlayerFrameMessages(hostRef, elementRef, renderIdRef, setFailedScenes);
  useEffect(() => () => handle.releaseDecoders('unmount'), [handle]);

  return (
    <div ref={hostRef} data-testid="timeline-player-surface"
      className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-sm border border-border bg-secondary">
      {preparingPreview ? (
        <span role="status" className="pointer-events-none absolute z-10 inline-flex items-center gap-2 rounded-sm border border-border bg-card/90 px-2.5 py-1.5 type-caption text-muted-foreground shadow-inset-hairline">
          <span aria-hidden="true" className="size-3 animate-spin rounded-pill border-2 border-current border-t-transparent" />
          {'Preparing preview…'}
        </span>
      ) : retryMotionPreview ? (
        <div className="absolute right-2 bottom-2 left-2 z-10 flex items-center justify-between gap-2 rounded-sm border border-border bg-card/95 px-2.5 py-1.5 type-caption text-foreground shadow-inset-hairline">
          <span role="status">Some motion could not load.</span>
          <Button label="Try again" variant="secondary" size="sm" onClick={retryMotionPreview} />
        </div>
      ) : !html && <span className="type-micro text-muted-foreground select-none">Preview idle</span>}
      {html && failedScenes > 0 && (
        <p role="status" data-testid="timeline-player-scene-warning"
          className="pointer-events-none absolute top-2 right-2 left-2 z-10 rounded-sm border border-border bg-card/95 px-2.5 py-1.5 type-caption text-foreground shadow-inset-hairline">
          {failedScenes === 1 ? '1 scene' : `${failedScenes} scenes`}
          {' could not play in preview. Ask the agent to repair the affected motion.'}
        </p>
      )}
      {createElement('hyperframes-player', { ref: setPlayerElement, 'sandbox-origin': '', ...(interactivePreview ? { controls: '', autoplay: '' } : { 'disable-click-to-play': '' }), 'assets-loading-ui': 'none', className: html ? 'h-full w-full' : 'hidden' })}
    </div>
  );
}
