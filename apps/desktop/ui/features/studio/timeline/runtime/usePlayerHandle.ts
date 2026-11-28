import { useCallback, useMemo, useRef } from 'react';
import type { PlanMediaEntry, SourceRef } from 'exec-video/model';
import type { CompileMode, MediaUse, VendorAssetName } from 'exec-video/compile';
import { studioMediaDerivedSource, studioMediaLeasedSource, studioMediaPreviewSource, studioMotion3dBridgeSource, studioMotion3dModelSource, studioMotionFontSource } from '../../../../platform/tauri/studio/media.js';
import { extractInlineTimelineSpec } from '../model/inline-timeline-spec.js';
import { selectMediaUse } from '../model/timeline-selectors.js';

// Move off the unversioned URLs that older desktop builds cached as immutable.
const PREVIEW_RUNTIME_REVISION = 4;
const PREVIEW_RUNTIME_DIR = '/studio/video';
const PREVIEW_HELPER_FILES = ['player-motion-vm.js', 'player-bridge.js'] as const;
const PREVIEW_SCRIPT_TAG = /<script src=(["'])([^"'<>]+)\1><\/script>/g;

function previewRuntimeUrl(origin: string, file: string): string {
  return `${origin}${PREVIEW_RUNTIME_DIR}/${file}?preview=${PREVIEW_RUNTIME_REVISION}`;
}

const IMAGE_EXTENSIONS: Record<string, true> = { png: true, jpg: true, jpeg: true, webp: true, gif: true };
let cachedPlayerPromise: Promise<void> | null = null;

export type DecoderReleaseReason = 'idle' | 'hidden' | 'unmount';

export function resetPlayerScriptLoaderForTests(): void {
  cachedPlayerPromise = null;
}

export function loadPlayerVendorScript(doc: Document = document): Promise<void> {
  if (typeof customElements !== 'undefined' && customElements.get('hyperframes-player')) return Promise.resolve();
  if (doc.defaultView && 'happyDOM' in doc.defaultView) return Promise.resolve();
  if (cachedPlayerPromise) return cachedPlayerPromise;
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const script = doc.createElement('script');
  script.src = previewRuntimeUrl('', 'player.js');
  script.async = true;
  script.dataset.execHfPlayer = '1';
  script.onload = () => resolve();
  script.onerror = () => { script.remove(); reject(new Error('Preview player runtime could not be loaded.')); };
  try { (doc.head ?? doc.documentElement).appendChild(script); }
  catch (err) { script.remove(); reject(err instanceof Error ? err : new Error('Preview player runtime could not be loaded.')); }
  cachedPlayerPromise = promise.catch((error: unknown) => { cachedPlayerPromise = null; throw error; });
  return cachedPlayerPromise;
}

const PREVIEW_VENDOR_FILES: Record<Exclude<VendorAssetName, 'motion3d-bridge'>, string> = {
  'hf-runtime': 'hyperframe.runtime.iife.js',
  gsap: 'gsap.min.js',
  kit: 'exec-kit.iife.js',
};

export function resolvePreviewVendor(origin: string, name: VendorAssetName, projectId?: string): string {
  if (name === 'motion3d-bridge') return projectId ? (studioMotion3dBridgeSource(projectId) ?? '') : '';
  return previewRuntimeUrl(origin, PREVIEW_VENDOR_FILES[name]);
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
  if (ext === 'glb') return studioMotion3dModelSource(projectId, source.hash) ?? '';
  if (ext === 'woff2') return studioMotionFontSource(projectId, source.hash) ?? '';
  if (IMAGE_EXTENSIONS[ext]) return studioMediaPreviewSource(projectId, source.hash, ext as 'png' | 'jpg' | 'jpeg' | 'webp' | 'gif') ?? '';
  const token = leaseTokens.get(source.hash);
  if (!token) return '';
  const effectiveUse = requestedUse === 'proxy' ? 'proxy' : selectMediaUse(mediaEntry, mode);
  const target = effectiveUse === 'proxy' ? ({ kind: 'proxy' } as const) : ({ kind: 'original', ext } as const);
  return studioMediaLeasedSource(projectId, source.hash, target, token) ?? '';
}

/** Only a cut with video or audio elements holds decoders worth releasing; a motion-only cut has none. */
export function holdsDecoders(compiledHtml: string): boolean {
  return /<(?:video|audio)[\s>]/i.test(compiledHtml);
}

const SAFE_CSP_ORIGIN_RE = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?|tauri:\/\/[a-z0-9.-]+|https:\/\/tauri\.localhost)$/i;
const CSP_META_RE = /(<meta\b[^>]*\bhttp-equiv\s*=\s*(["'])Content-Security-Policy\2[^>]*\bcontent\s*=\s*(["']))((?:(?!\3)[\s\S])*)(\3[^>]*>)/gi;

const RENDER_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

/** `renderId` is stamped on the bridge tag so the parent can tell which srcdoc a status message came from. */
export function buildPlayerSrcdoc(compiledHtml: string, origin: string, renderId?: string): string {
  const cleanOrigin = origin && origin !== 'null' ? origin.replace(/\/$/, '') : '';
  const { strippedHtml, spec } = extractInlineTimelineSpec(compiledHtml);
  const helperPaths = PREVIEW_HELPER_FILES.map(file => `${PREVIEW_RUNTIME_DIR}/${file}`);
  let html = strippedHtml.replace(PREVIEW_SCRIPT_TAG, (tag: string, _quote: string, src: string) => {
    const [path] = src.split(/[?#]/, 1);
    return helperPaths.some(helper => path === helper || path === `${cleanOrigin}${helper}`) ? '' : tag;
  });
  if (cleanOrigin && SAFE_CSP_ORIGIN_RE.test(cleanOrigin)) {
    html = html.replace(CSP_META_RE, (_m, pre: string, _q1: string, _q2: string, content: string, post: string) => {
      const narrowed = content
        .replace(/\bhttp:\/\/127\.0\.0\.1:\*\s+http:\/\/localhost:\*/g, cleanOrigin)
        .replace(/\bhttp:\/\/(?:127\.0\.0\.1|localhost):\*/g, cleanOrigin);
      return `${pre}${narrowed}${post}`;
    });
  }
  const specJson = JSON.stringify(spec).replace(/</g, '\\u003c');
  const specTag = `<script type="application/json" id="exec-timeline-spec">${specJson}</script>`;
  const idAttr = renderId && RENDER_ID_RE.test(renderId) ? ` data-exec-render-id="${renderId}"` : '';
  const helperTags = PREVIEW_HELPER_FILES.map(file => (
    `<script src="${previewRuntimeUrl(cleanOrigin, file)}"${file === 'player-bridge.js' ? idAttr : ''}></script>`
  )).join('');
  const injection = `${specTag}${helperTags}`;
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => `${injection}</body>`) : `${html}${injection}`;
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
  readonly ready?: boolean;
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
  readonly releaseDecoders: (reason: DecoderReleaseReason, keepFrame?: boolean) => void;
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

  const releaseDecoders = useCallback((reason: DecoderReleaseReason, keepFrame = false) => {
    const el = playerRef.current;
    postToBridge({ action: 'release-decoders' });
    el?.pause?.();
    el?.stopMedia?.();
    if (!keepFrame) el?.removeAttribute('srcdoc');
    onReleasedRef.current?.(reason);
  }, [postToBridge]);

  return useMemo(() => ({ attachElement, syncPlayback, syncWindow, seekSeconds, releaseDecoders }), [
    attachElement, syncPlayback, syncWindow, seekSeconds, releaseDecoders,
  ]);
}
