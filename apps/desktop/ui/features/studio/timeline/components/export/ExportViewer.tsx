import { useCallback, useEffect, useRef } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../../../components/EmptyStateCard.js';
import { IconAction } from '../../../../../components/IconAction.js';
import { FolderOpenGlyph, VideoFileGlyph, XGlyph } from '../../../../../components/icons/index.js';
import { Modal } from '../../../../../components/Modal.js';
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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const src = studioExportViewerSource(projectId, handle);

  // The latest `onClose` is read at call time so an inline arrow in the parent never changes `handleClose`.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const handleClose = useCallback(() => {
    releaseVideoElement(videoRef.current);
    onCloseRef.current();
  }, []);

  // Bind and release the same resource so effect replay and source changes keep the current video attached.
  useEffect(() => {
    const element = videoRef.current;
    if (!element || !src) return;
    element.setAttribute('src', src);
    return () => releaseVideoElement(element);
  }, [src]);

  return (
    <Modal open title={fileName || 'Exported video'} width={768} bare onClose={handleClose}>
      <div data-testid="export-viewer-dialog" className="flex w-full flex-col overflow-hidden bg-card text-foreground">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
          <span className="truncate type-caption font-medium text-foreground">
            {fileName || 'Exported video'}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              label="Show in Finder"
              variant="secondary"
              size="sm"
              icon={<Icon icon={FolderOpenGlyph} size="xsm" color="inherit" />}
              onClick={onReveal}
            />
            <IconAction
              label="Close video viewer"
              icon={XGlyph}
              testId="export-viewer-close"
              onClick={handleClose}
              hasTooltip={false}
            />
          </div>
        </div>
        <div className="flex items-center justify-center bg-secondary p-3">
          {src ? (
            <video
              ref={videoRef}
              controls
              playsInline
              className="max-h-96 w-full rounded-sm bg-secondary object-contain"
            />
          ) : (
            <EmptyStateCard
              variant="compact"
              icon={VideoFileGlyph}
              title="Video unavailable"
              description="This video handle is no longer available."
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
