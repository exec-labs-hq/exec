import { useCallback, useMemo, useRef } from 'react';
import type { PlanMediaEntry, SourceRef } from 'exec-video/model';
import type { CompileMode, MediaUse } from 'exec-video/compile';
import {
  studioMediaDerivedSource,
  studioMediaLeasedSource,
  studioMediaPreviewSource,
} from '../../../../platform/tauri/studio/media.js';
import { extractInlineTimelineSpec } from '../model/inline-timeline-spec.js';
import { selectMediaUse } from '../model/timeline-selectors.js';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
let cachedPlayerPromise: Promise<void> | null = null;

export type DecoderReleaseReason = 'idle' | 'hidden' | 'unmount';

export function resetPlayerScriptLoaderForTests(): void {
  cachedPlayerPromise = null;
}

export function loadPlayerVendorScript(doc: Document = document): Promise<void> {
  if (typeof customElements !== 'undefined' && customElements.get('hyperframes-player')) {
    return Promise.resolve();
  }
  if (doc.defaultView && 'happyDOM' in doc.defaultView) return Promise.resolve();
  if (cachedPlayerPromise) return cachedPlayerPromise;
  cachedPlayerPromise = new Promise<void>((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = '/studio/video/player.js';
    script.async = true;
    script.dataset.execHfPlayer = '1';
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('Preview player runtime could not be loaded.'));
    };
    try {
      (doc.head ?? doc.documentElement).appendChild(script);
    } catch (err) {
      script.remove();
      reject(err instanceof Error ? err : new Error('Preview player runtime could not be loaded.'));
    }
  }).catch((error: unknown) => {
    cachedPlayerPromise = null;
    throw error;
  });
  return cachedPlayerPromise;
}

export interface ResolveTimelineMediaArgs {
  readonly projectId: string;
  readonly source: SourceRef;
  readonly requestedUse: MediaUse;
  readonly mode: CompileMode;
  readonly mediaEntry?: PlanMediaEntry | undefined;
  readonly leaseTokens: ReadonlyMap<string, string>;
}

export function resolveTimelineMedia({
  projectId, source, requestedUse, mode, mediaEntry, leaseTokens,
}: ResolveTimelineMediaArgs): string {
  const ext = source.ext.toLowerCase();
  if (requestedUse === 'poster') return studioMediaDerivedSource(projectId, source.hash, 'poster-v1.jpg') ?? '';
  if (IMAGE_EXTENSIONS.has(ext)) {
    return studioMediaPreviewSource(projectId, source.hash, ext as 'png' | 'jpg' | 'jpeg' | 'webp' | 'gif') ?? '';
  }
  const token = leaseTokens.get(source.hash);
  if (!token) return '';
  const effectiveUse = requestedUse === 'proxy' ? 'proxy' : selectMediaUse(mediaEntry, mode);
  const target = effectiveUse === 'proxy' ? ({ kind: 'proxy' } as const) : ({ kind: 'original', ext } as const);
  return studioMediaLeasedSource(projectId, source.hash, target, token) ?? '';
}

export function buildPlayerSrcdoc(compiledHtml: string, origin: string): string {
  const cleanOrigin = origin && origin !== 'null' ? origin.replace(/\/$/, '') : '';
  const vmSrc = `${cleanOrigin}/studio/video/player-motion-vm.js`;
  const bridgeSrc = `${cleanOrigin}/studio/video/player-bridge.js`;
  const { strippedHtml, spec } = extractInlineTimelineSpec(compiledHtml);
  const specJson = JSON.stringify(spec).replace(/</g, '\\u003c');
  const specTag = `<script type="application/json" id="exec-timeline-spec">${specJson}</script>`;
  const vmTag = strippedHtml.includes(vmSrc) ? '' : `<script src="${vmSrc}"></script>`;
  const bridgeTag = strippedHtml.includes(bridgeSrc) ? '' : `<script src="${bridgeSrc}"></script>`;
  const injection = `${specTag}${vmTag}${bridgeTag}`;
  return /<\/body>/i.test(strippedHtml)
    ? strippedHtml.replace(/<\/body>/i, `${injection}</body>`)
    : `${strippedHtml}${injection}`;
}

export interface SandboxProbePorts {
  readonly getParentDoc: () => unknown;
  readonly getTopDoc: () => unknown;
  readonly getLocalStorage: () => unknown;
  readonly fetchUrl: (url: string) => Promise<unknown>;
}

export interface SandboxProbeResult {
  readonly parentBlocked: boolean;
  readonly topBlocked: boolean;
  readonly storageBlocked: boolean;
  readonly fetchBlocked: boolean;
}

export async function probeSandboxIsolation(ports: SandboxProbePorts): Promise<SandboxProbeResult> {
  let parentBlocked = false, topBlocked = false, storageBlocked = false, fetchBlocked = false;
  try { void ports.getParentDoc(); } catch { parentBlocked = true; }
  try { void ports.getTopDoc(); } catch { topBlocked = true; }
  try { void ports.getLocalStorage(); } catch { storageBlocked = true; }
  try { await ports.fetchUrl('https://example.com'); } catch { fetchBlocked = true; }
  return { parentBlocked, topBlocked, storageBlocked, fetchBlocked };
}

export interface HyperframesPlayerElement extends HTMLElement {
  readonly iframeElement?: HTMLIFrameElement;
  play?: () => void;
  pause?: () => void;
  seek?: (seconds: number) => void;
  stopMedia?: () => void;
  muted?: boolean;
}

export interface PlayerHandle {
  readonly attachElement: (el: HyperframesPlayerElement | null) => void;
  readonly syncPlayback: (playing: boolean, timeSeconds: number) => void;
  readonly syncWindow: (timeSeconds: number) => void;
  readonly seekSeconds: (timeSeconds: number) => void;
  readonly releaseDecoders: (reason: DecoderReleaseReason) => void;
}

export function usePlayerHandle(onReleased?: (reason: DecoderReleaseReason) => void): PlayerHandle {
  const playerRef = useRef<HyperframesPlayerElement | null>(null);
  const onReleasedRef = useRef(onReleased);
  onReleasedRef.current = onReleased;

  const postToBridge = useCallback((payload: Record<string, unknown>) => {
    const el = playerRef.current;
    const win = el?.iframeElement?.contentWindow ?? el?.querySelector('iframe')?.contentWindow;
    try { win?.postMessage({ source: 'exec-player', ...payload }, '*'); } catch {}
  }, []);

  const attachElement = useCallback((el: HyperframesPlayerElement | null) => { playerRef.current = el; }, []);
  const syncWindow = useCallback((timeSeconds: number) => { postToBridge({ action: 'sync-window', timeSeconds }); }, [postToBridge]);

  const seekSeconds = useCallback((timeSeconds: number) => {
    postToBridge({ action: 'sync-window', timeSeconds });
    playerRef.current?.seek?.(timeSeconds);
  }, [postToBridge]);

  const syncPlayback = useCallback((playing: boolean, timeSeconds: number) => {
    const el = playerRef.current;
    if (!el) return;
    postToBridge({ action: 'sync-window', timeSeconds });
    if (playing) { el.seek?.(timeSeconds); el.play?.(); }
    else el.pause?.();
  }, [postToBridge]);

  const releaseDecoders = useCallback((reason: DecoderReleaseReason) => {
    const el = playerRef.current;
    postToBridge({ action: 'release-decoders' });
    el?.pause?.();
    el?.stopMedia?.();
    el?.removeAttribute('srcdoc');
    onReleasedRef.current?.(reason);
  }, [postToBridge]);

  return useMemo(
    () => ({ attachElement, syncPlayback, syncWindow, seekSeconds, releaseDecoders }),
    [attachElement, syncPlayback, syncWindow, seekSeconds, releaseDecoders],
  );
}
