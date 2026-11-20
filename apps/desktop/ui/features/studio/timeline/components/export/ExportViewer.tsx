import { useCallback, useEffect, useRef } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { studioExportViewerSource } from '../../../../../platform/tauri/studio/export.js';

export interface ExportViewerProps {
  readonly projectId: string;
  readonly handle: string;
  readonly fileName: string;
  readonly onReveal: () => void;
  readonly onClose: () => void;
}

export function releaseVideoElement(el: HTMLVideoElement | null): void {
  if (!el) return;
  try {
    el.pause();
  } catch {}
  el.removeAttribute('src');
  try {
    el.load();
  } catch {}
}

export default function ExportViewer({
  projectId,
  handle,
  fileName,
  onReveal,
  onClose,
}: ExportViewerProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const src = studioExportViewerSource(projectId, handle);

  // The latest `onClose` is read at call time so an inline arrow in the parent never changes `handleClose`.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const handleClose = useCallback(() => {
    releaseVideoElement(videoRef.current);
    onCloseRef.current();
  }, []);

  // The element is captured while mounted: React clears `videoRef` before this cleanup runs on unmount.
  useEffect(() => {
    const element = videoRef.current;
    return () => releaseVideoElement(element);
  }, [src]);

  useEffect(() => {
    const doc = dialogRef.current?.ownerDocument ?? document;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        handleClose();
      }
    };
    doc.addEventListener('keydown', onKeyDown);
    return () => doc.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={fileName || 'Exported video'}
      data-testid="export-viewer-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-6 backdrop-blur-xs"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) handleClose();
      }}
    >
      <div className="flex w-full max-w-3xl flex-col overflow-hidden rounded-card border border-border bg-canvas-panel text-foreground shadow-canvas-panel">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2">
          <span className="truncate type-caption font-medium text-foreground">
            {fileName || 'Exported video'}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onReveal}
              className="inline-flex items-center gap-1 rounded-sm border border-border bg-control px-2.5 py-1 type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
            >
              <FolderOpen size={12} />
              Show in Finder
            </button>
            <button
              type="button"
              data-testid="export-viewer-close"
              aria-label="Close video viewer"
              onClick={handleClose}
              className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
            >
              <X size={14} />
            </button>
          </div>
        </div>
        <div className="flex items-center justify-center bg-secondary p-3">
          {src ? (
            <video
              ref={videoRef}
              controls
              playsInline
              src={src}
              className="max-h-96 w-full rounded-sm bg-secondary object-contain"
            />
          ) : (
            <p className="py-10 type-caption text-muted-foreground">
              This video handle is no longer available.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
