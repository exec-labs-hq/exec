/**
 * Reading an image in the center pane.
 *
 * The browser already has a correct, hardware-accelerated, memory-managed image
 * decoder, so this component's job is to get out of its way and handle the two
 * things it does not do: report failure in this application's voice, and size
 * the image to the pane.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Image as ImageGlyph } from 'lucide-react';
import { DocumentMessage } from './DocumentMessage.js';
import { LOADING_COPY, noticeCopy, sizeLabel } from './document-messages.js';
import { resolveScale, type ZoomMode } from './zoom.js';
import type { DocumentSource } from '../../../shared/ipc.js';

export function ImageDocumentView({
  source,
  url,
  zoomMode,
  onScaleChange,
  onReload,
}: {
  source: DocumentSource;
  url: string;
  /**
   * The mode, not a resolved number.
   *
   * Fit width is a promise that has to survive the next pane resize, and only
   * the component that knows the image's own dimensions and the size of the
   * space it has can keep that promise. Being handed a number computed elsewhere
   * is how the zoom controls came to do nothing for images at all.
   */
  zoomMode: ZoomMode;
  /** Reports the resolved scale so the chrome can label the control honestly. */
  onScaleChange?: (scale: number) => void;
  onReload: () => void;
}): React.JSX.Element {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  /** The image's own pixel size, which is what zoom is a multiple of. */
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ width: 0, height: 0 });

  // Reset when the document changes. Without this a failed image followed by a
  // good one would stay on the failure, because the state outlives the URL.
  useEffect(() => {
    setPhase('loading');
    setNatural(null);
  }, [url]);

  // Fit is measured from the pane, so it has to be re-measured when the pane
  // changes. A split-handle drag resizes the element without resizing the
  // window, which is why this observes the element rather than listening for
  // window resize.
  useLayoutEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setFrame((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const zoom = natural
    ? resolveScale(zoomMode, natural, frame)
    : zoomMode.kind === 'fixed'
      ? zoomMode.scale
      : 1;

  useEffect(() => {
    onScaleChange?.(zoom);
  }, [zoom, onScaleChange]);

  if (phase === 'failed') {
    return (
      <DocumentMessage
        copy={noticeCopy('corrupt', source.format, sizeLabel(source.sizeLimit))}
        glyph={ImageGlyph}
        actionLabel="Try again"
        onAction={onReload}
      />
    );
  }

  return (
    <div ref={frameRef} className="relative h-full overflow-auto bg-muted/30">
      {phase === 'loading' ? (
        <div className="absolute inset-0">
          <DocumentMessage copy={LOADING_COPY} glyph={ImageGlyph} busy />
        </div>
      ) : null}
      <div className="grid min-h-full place-items-center p-6">
        {/*
          The checkerboard sits on the plate rather than on the pane, so it is
          exactly the size of the image and reads as part of it. An icon that is
          mostly transparent is otherwise invisible against a dark pane, which is
          most of what a repository contains: favicons, logos, icon sets.
        */}
        <div
          className="image-transparency rounded-sm shadow-panel"
          style={{ visibility: phase === 'ready' ? 'visible' : 'hidden' }}
        >
          <img
            src={url}
            alt={source.name}
            onLoad={(event) => {
              const image = event.currentTarget;
              setNatural({ width: image.naturalWidth, height: image.naturalHeight });
              setPhase('ready');
            }}
            onError={() => setPhase('failed')}
            // Zoom is a multiple of the image's own pixels, not of the pane.
            // Sizing against the container would make the same image render at a
            // different size in a split pane than in a full one, so "100%" would
            // mean two different things on one screen.
            style={
              natural
                ? { width: natural.width * zoom, height: natural.height * zoom }
                : undefined
            }
            className="block max-w-none rounded-sm"
            // Dragging the image out would carry a capability URL that stops
            // working the moment the tab closes, so the drop target elsewhere
            // would receive a link to nothing.
            draggable={false}
          />
        </div>
      </div>
    </div>
  );
}
