import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { createSurfaceVisibilityController } from '@exec-studio/input/surface/suspension';
import type { Fps } from 'exec-video/model';
import { useIdleRelease } from '../runtime/useIdleRelease.js';
import {
  buildPlayerSrcdoc,
  loadPlayerVendorScript,
  resetPlayerScriptLoaderForTests,
  usePlayerHandle,
  type DecoderReleaseReason,
  type HyperframesPlayerElement,
} from '../runtime/usePlayerHandle.js';

export { loadPlayerVendorScript, resetPlayerScriptLoaderForTests };

export interface PlayerSurfaceProps {
  readonly html: string | null;
  readonly planHash: string;
  readonly playing: boolean;
  readonly frame: number;
  readonly fps: Fps;
  readonly muted: boolean;
  readonly surfaceVisible?: boolean;
  readonly ensureScriptLoaded?: () => Promise<void>;
  readonly onPlayerSeconds?: (seconds: number) => void;
  readonly onPlayerEnded?: () => void;
  readonly onDecodersReleased?: (reason: DecoderReleaseReason) => void;
}

export default function PlayerSurface({
  html, playing, frame, fps, muted, surfaceVisible = true,
  ensureScriptLoaded, onPlayerSeconds, onPlayerEnded, onDecodersReleased,
}: PlayerSurfaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const elementRef = useRef<HyperframesPlayerElement | null>(null);
  const destroyedRef = useRef(false);
  const releasedRef = useRef(false);
  const wasPlayingRef = useRef(false);
  const lastLoadedHtmlRef = useRef<string | null>(null);
  const lastPlannedHtmlRef = useRef<string | null>(null);
  const lastRestoreEpochRef = useRef(0);
  const lastSyncedFrameRef = useRef<number>(frame);
  const [scriptReady, setScriptReady] = useState(
    () => typeof customElements !== 'undefined' && Boolean(customElements.get('hyperframes-player')),
  );
  const [hasLiveDecoder, setHasLiveDecoder] = useState(false);
  const [restoreEpoch, setRestoreEpoch] = useState(0);

  const handle = usePlayerHandle(onDecodersReleased);
  const callbacksRef = useRef({ onPlayerSeconds, onPlayerEnded });
  callbacksRef.current = { onPlayerSeconds, onPlayerEnded };
  const visibilityRef = useRef<ReturnType<typeof createSurfaceVisibilityController> | null>(null);

  useEffect(() => {
    destroyedRef.current = false;
    const loader = ensureScriptLoaded ? ensureScriptLoaded() : loadPlayerVendorScript(hostRef.current?.ownerDocument ?? document);
    void loader.then(() => { if (!destroyedRef.current) setScriptReady(true); }).catch(() => {});
    return () => { destroyedRef.current = true; };
  }, [ensureScriptLoaded]);

  useEffect(() => {
    const controller = createSurfaceVisibilityController({
      initialVisible: surfaceVisible,
      getDocument: () => hostRef.current?.ownerDocument ?? null,
      isDestroyed: () => destroyedRef.current,
      isSuspended: () => releasedRef.current,
      onHide: () => {
        wasPlayingRef.current = false;
        handle.syncPlayback(false, lastSyncedFrameRef.current / fps);
      },
      onUnhide: () => setRestoreEpoch((v) => v + 1),
      onInactiveTimeout: () => {
        releasedRef.current = true;
        wasPlayingRef.current = false;
        lastLoadedHtmlRef.current = null;
        setHasLiveDecoder(false);
        handle.releaseDecoders('hidden');
      },
    });
    visibilityRef.current = controller;
    return () => { visibilityRef.current = null; controller.destroy(); };
  }, [fps, handle]);

  useEffect(() => { visibilityRef.current?.setVisible(surfaceVisible); }, [surfaceVisible]);

  useIdleRelease({
    playing: playing && surfaceVisible,
    hasLiveDecoder,
    onRelease: useCallback(() => {
      releasedRef.current = true;
      wasPlayingRef.current = false;
      lastLoadedHtmlRef.current = null;
      setHasLiveDecoder(false);
      handle.releaseDecoders('idle');
    }, [handle]),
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
    const onTimeUpdate = (event: Event) => {
      const t = (event as CustomEvent<{ currentTime?: number }>).detail?.currentTime;
      if (typeof t === 'number') callbacksRef.current.onPlayerSeconds?.(t);
    };
    const onEnded = () => callbacksRef.current.onPlayerEnded?.();
    const onReady = () => {
      const win = el.iframeElement?.contentWindow ?? el.querySelector('iframe')?.contentWindow;
      try {
        win?.postMessage({ source: 'hf-parent', type: 'control', action: 'set-web-audio-media-disabled', disabled: true, protocolVersion: 1, capabilities: ['seconds-time'], fps: { numerator: fps, denominator: 1 } }, '*');
      } catch {}
    };
    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('ended', onEnded);
    el.addEventListener('ready', onReady);
    return () => {
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('ready', onReady);
    };
  }, [fps, scriptReady]);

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
      lastLoadedHtmlRef.current = null;
      lastPlannedHtmlRef.current = null;
      wasPlayingRef.current = false;
      setHasLiveDecoder(false);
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
      el.setAttribute('srcdoc', buildPlayerSrcdoc(html, origin));
      lastLoadedHtmlRef.current = html;
      releasedRef.current = false;
      justLoaded = true;
      setHasLiveDecoder(true);
    }

    if (!releasedRef.current) {
      const sec = frame / fps;
      if (playing) {
        if (!wasPlayingRef.current || justLoaded) handle.syncPlayback(true, sec);
        else handle.syncWindow(sec);
      } else if (wasPlayingRef.current) {
        handle.syncPlayback(false, sec);
      } else if (frameMoved || justLoaded) {
        handle.seekSeconds(sec);
      }
      wasPlayingRef.current = playing;
    }
    lastSyncedFrameRef.current = frame;
  }, [html, playing, frame, fps, scriptReady, surfaceVisible, restoreEpoch, handle]);

  useEffect(() => () => handle.releaseDecoders('unmount'), [handle]);

  return (
    <div
      ref={hostRef}
      data-testid="timeline-player-surface"
      className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-sm border border-border bg-secondary"
    >
      {!html && <span className="type-micro text-muted-foreground select-none">Preview idle</span>}
      {createElement('hyperframes-player', {
        ref: setPlayerElement,
        'sandbox-origin': '',
        'disable-click-to-play': '',
        'assets-loading-ui': 'none',
        className: html ? 'h-full w-full' : 'hidden',
      })}
    </div>
  );
}
