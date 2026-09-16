import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Image as ImageGlyph } from 'lucide-react';

import type { DocumentSource } from '../../../../../entities/workspace/model/documents.js';
import { LOADING_COPY, noticeCopy, sizeLabel } from '../../model/messages.js';
import type { PdfZoomMode } from '../../pdf/model/contracts.js';
import { resolveScale } from '../../pdf/model/zoom.js';
import { DocumentMessage } from '../../pdf/components/DocumentMessage.js';

export interface ImageDocumentViewProps {
  source: DocumentSource;
  url: string;
  zoomMode: PdfZoomMode;
  onScaleChange?: (scale: number) => void;
  onReload: () => void;
}

/** Browser-native image rendering with reader-owned scale and failure state. */
export function ImageDocumentView({
  source,
  url,
  zoomMode,
  onScaleChange,
  onReload,
}: ImageDocumentViewProps): React.JSX.Element {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ width: 0, height: 0 });

  useEffect(() => {
    setPhase('loading');
    setNatural(null);
  }, [url]);
  useLayoutEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setFrame((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const zoom = natural
    ? resolveScale(zoomMode, natural, frame)
    : zoomMode.kind === 'fixed' ? zoomMode.scale : 1;
  useEffect(() => { onScaleChange?.(zoom); }, [zoom, onScaleChange]);

  if (phase === 'failed') {
    return <DocumentMessage copy={noticeCopy('corrupt', source.format, sizeLabel(source.sizeLimit))} glyph={ImageGlyph} actionLabel="Try again" onAction={onReload} />;
  }
  return (
    <div ref={frameRef} className="relative h-full overflow-auto bg-muted/30">
      {phase === 'loading' ? <div className="absolute inset-0"><DocumentMessage copy={LOADING_COPY} glyph={ImageGlyph} busy /></div> : null}
      <div className="grid min-h-full place-items-center p-6">
        <div className="image-transparency rounded-sm shadow-panel" style={{ visibility: phase === 'ready' ? 'visible' : 'hidden' }}>
          <img
            src={url}
            alt={source.name}
            onLoad={(event) => {
              const image = event.currentTarget;
              setNatural({ width: image.naturalWidth, height: image.naturalHeight });
              setPhase('ready');
            }}
            onError={() => setPhase('failed')}
            style={natural ? { width: natural.width * zoom, height: natural.height * zoom } : undefined}
            className="block max-w-none rounded-sm"
            draggable={false}
          />
        </div>
      </div>
    </div>
  );
}
