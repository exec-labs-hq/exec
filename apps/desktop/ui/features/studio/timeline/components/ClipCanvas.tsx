import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Fps, MediaClip } from 'exec-video/model';
import {
  computeVisibleClipSlice,
  samplePeakColumns,
  sourceTimeMsAtClipPx,
  spriteTileIndexForTimeMs,
  spriteTileRect,
} from '../model/derive-math.js';
import { AUDIO_LABEL_STRIP_PX } from '../model/layout.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import {
  sharedPeaksCache,
  sharedSpriteCache,
  type SpriteCacheEntry,
  type TimelinePeaksCache,
  type TimelineSpriteCache,
} from '../runtime/sprite-cache.js';

export interface ClipCanvasProps {
  readonly projectId: string;
  readonly clip: MediaClip;
  readonly fps: Fps;
  readonly pxPerFrame: number;
  readonly clipLeftPx: number;
  readonly clipWidthPx: number;
  readonly rowHeightPx: number;
  readonly scrollX: number;
  readonly viewportWidthPx: number;
  readonly derivedRevision: number;
  readonly drawScheduler: CanvasDrawScheduler;
  readonly spriteCache?: TimelineSpriteCache;
  readonly peaksCache?: TimelinePeaksCache;
}

export function ClipCanvas({
  projectId, clip, fps, pxPerFrame, clipLeftPx, clipWidthPx, rowHeightPx,
  scrollX, viewportWidthPx, derivedRevision, drawScheduler,
  spriteCache = sharedSpriteCache, peaksCache = sharedPeaksCache,
}: ClipCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeKeyRef = useRef('');
  const paintedKeyRef = useRef('');
  const hash = clip.src?.hash ?? '';
  const mediaKind = clip.mediaKind;
  const spriteKey = `${projectId}:${mediaKind}:${hash}`;
  const slice = computeVisibleClipSlice(clipLeftPx, clipWidthPx, scrollX, viewportWidthPx, 256, 256);
  const isVisible = slice.widthPx > 0;

  const [sprite, setSprite] = useState<SpriteCacheEntry | null>(() => {
    if (!isVisible || !hash || mediaKind === 'audio') return null;
    const hit = spriteCache.get(spriteKey);
    return hit && !hit.closed && hit.bitmap.width > 0 ? hit : null;
  });
  const [peaks, setPeaks] = useState<Uint8Array | null>(() =>
    isVisible && hash && mediaKind === 'audio' ? (peaksCache.get(`${projectId}:${hash}`) ?? null) : null,
  );
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    let alive = true;
    activeKeyRef.current = spriteKey;
    if (!isVisible || !hash) {
      setSprite(null);
      setPeaks(null);
      setSettled(true);
      return () => { activeKeyRef.current = ''; };
    }
    if (mediaKind === 'audio') {
      setSprite(null);
      const cached = peaksCache.get(`${projectId}:${hash}`);
      if (cached) {
        setPeaks(cached);
        setSettled(true);
        return () => { activeKeyRef.current = ''; };
      }
      setPeaks(null);
      setSettled(false);
      void peaksCache.load(projectId, hash).then((loaded) => {
        if (!alive) return;
        if (loaded) setPeaks(loaded);
        setSettled(true);
      });
    } else {
      setPeaks(null);
      const cached = spriteCache.get(spriteKey);
      if (cached && !cached.closed && cached.bitmap.width > 0) {
        setSprite(cached);
        setSettled(true);
        return () => { activeKeyRef.current = ''; };
      }
      setSprite(null);
      setSettled(false);
      void spriteCache.load(projectId, hash, mediaKind).then((loaded) => {
        if (!alive) return;
        if (loaded) setSprite(loaded);
        setSettled(true);
      });
    }
    return () => { alive = false; activeKeyRef.current = ''; };
  }, [isVisible, projectId, hash, mediaKind, spriteKey, derivedRevision, spriteCache, peaksCache]);
  // A waveform sits below the clip's label strip; a film strip runs full height under a fade (ClipView).
  const topPx = mediaKind === 'audio' ? AUDIO_LABEL_STRIP_PX : 0;
  const innerHeight = Math.max(8, rowHeightPx - 8 - topPx);
  const hasPayload = mediaKind === 'audio' ? peaks !== null : sprite !== null;

  useEffect(() => {
    if (!isVisible || mediaKind === 'audio' || !sprite || (!sprite.closed && sprite.bitmap.width > 0)) return;
    const expected = spriteKey;
    void spriteCache.load(projectId, hash, mediaKind).then((reloaded) => {
      if (activeKeyRef.current === expected && reloaded) setSprite(reloaded);
    });
  }, [isVisible, scrollX, mediaKind, sprite, spriteKey, spriteCache, projectId, hash]);

  useLayoutEffect(() => {
    if (!hasPayload || !isVisible) {
      paintedKeyRef.current = '';
      return;
    }
    const paint = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (mediaKind !== 'audio' && sprite && (sprite.closed || sprite.bitmap.width <= 0)) return;
      let ctx: CanvasRenderingContext2D | null = null;
      try { ctx = canvas.getContext('2d'); } catch { return; }
      if (!ctx) return;
      if (canvas.width !== slice.widthPx) canvas.width = slice.widthPx;
      if (canvas.height !== innerHeight) canvas.height = innerHeight;
      ctx.clearRect(0, 0, slice.widthPx, innerHeight);

      if (mediaKind === 'audio' && peaks) {
        const computedColor = canvas.ownerDocument?.defaultView?.getComputedStyle(canvas).color;
        ctx.fillStyle = computedColor && computedColor.length > 0 ? computedColor : 'currentColor';
        const cols = samplePeakColumns(peaks, { widthPx: slice.widthPx, offsetPx: slice.offsetPx, inMs: clip.inMs, speed: clip.speed, fps, pxPerFrame });
        const midY = innerHeight / 2;
        for (let x = 0; x < cols.length; x += 3) {
          const amp = Math.max(cols[x] ?? 0, cols[x + 1] ?? 0, cols[x + 2] ?? 0) / 255;
          const barH = Math.max(2, Math.round(amp * (innerHeight - 6)));
          ctx.fillRect(x, Math.round(midY - barH / 2), 2, barH);
        }
      } else if (sprite) {
        const aspect = sprite.meta.tileW / Math.max(1, sprite.meta.tileH);
        const thumbW = Math.max(20, Math.round(innerHeight * aspect));
        const firstCol = Math.floor(slice.offsetPx / thumbW);
        const lastCol = Math.ceil((slice.offsetPx + slice.widthPx) / thumbW);
        const sourceImg = sprite.bitmap as unknown as CanvasImageSource;
        for (let col = firstCol; col < lastCol; col++) {
          const clipX = col * thumbW;
          const tMs = sourceTimeMsAtClipPx(clipX, clip.inMs, clip.speed, fps, pxPerFrame);
          const rect = spriteTileRect(spriteTileIndexForTimeMs(tMs, sprite.meta), sprite.meta);
          ctx.drawImage(sourceImg, rect.sx, rect.sy, rect.sw, rect.sh, clipX - slice.offsetPx, 0, thumbW - 1, innerHeight);
        }
      }
      paintedKeyRef.current = spriteKey;
    };
    if (paintedKeyRef.current === spriteKey) {
      paint();
      return;
    }
    drawScheduler.schedule(paint);
    return () => { drawScheduler.unschedule(paint); };
  }, [hasPayload, isVisible, slice.offsetPx, slice.widthPx, innerHeight, mediaKind, peaks, sprite, spriteKey, clip.inMs, clip.speed, fps, pxPerFrame, drawScheduler]);

  if (!isVisible) return null;

  if (!hasPayload) {
    if (!settled) {
      return (
        <div
          data-testid="clip-derive-shimmer"
          aria-hidden={true}
          className="pointer-events-none absolute inset-0 bg-muted/40 motion-safe:animate-pulse motion-reduce:animate-none"
        />
      );
    }
    if (mediaKind === 'audio') {
      return (
        <div
          data-testid="clip-derive-fallback"
          aria-hidden={true}
          style={{ left: `${slice.offsetPx}px`, top: `${topPx}px`, width: `${slice.widthPx}px`, height: `${innerHeight}px` }}
          className="pointer-events-none absolute flex items-center opacity-50"
        >
          <div className="h-0.5 w-full rounded-sm bg-current" />
        </div>
      );
    }
    return null;
  }
  return (
    <canvas
      ref={canvasRef}
      aria-hidden={true}
      style={{ left: `${slice.offsetPx}px`, top: `${topPx}px`, width: `${slice.widthPx}px`, height: `${innerHeight}px` }}
      className="pointer-events-none absolute opacity-70"
    />
  );
}
