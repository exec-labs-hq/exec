import { useState } from 'react';

import {
  openHarnessArtifactLocal,
  readHarnessArtifactRange,
  saveHarnessArtifactCopy,
} from '../../../../platform/tauri/harness/artifacts.js';
import { artifactFileName, artifactPresentation } from '../model/harness-transcript/public.js';
import { decodeBase64Text } from '../model/tool-presentation.js';

export const OUTPUT_RANGE_BYTES = 64 * 1024;
const COPY_CONFIRM_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 256 * 1024;

interface ArtifactOutputInput {
  artifactId: string;
  label: string;
  mediaType: string | null;
  byteCount: number | null;
  complete: boolean;
}

export function useArtifactOutput({
  artifactId,
  label,
  mediaType,
  byteCount,
  complete,
}: ArtifactOutputInput) {
  const presentation = artifactPresentation(mediaType);
  const [text, setText] = useState('');
  const [rangeOffset, setRangeOffset] = useState(0);
  const [loadedBytes, setLoadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(byteCount ?? 0);
  const [expanded, setExpanded] = useState(false);
  const [loadingAction, setLoadingAction] = useState<'inspect' | 'copy' | 'open' | 'save' | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [imageSource, setImageSource] = useState<string | null>(null);

  const loadRange = async (offset = rangeOffset): Promise<void> => {
    if (loadingAction || (totalBytes > 0 && offset >= totalBytes)) return;
    setLoadingAction('inspect');
    setLoadError(false);
    try {
      const range = await readHarnessArtifactRange(
        artifactId,
        offset,
        presentation === 'image' ? MAX_IMAGE_PREVIEW_BYTES : OUTPUT_RANGE_BYTES,
      );
      if (presentation === 'image') {
        setImageSource(`data:${mediaType ?? 'application/octet-stream'};base64,${range.dataBase64}`);
      } else {
        setText(decodeBase64Text(range.dataBase64));
      }
      setRangeOffset(range.offset);
      setLoadedBytes(range.byteCount);
      setTotalBytes(range.totalBytes);
      setExpanded(true);
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  const copyText = async (): Promise<void> => {
    if (totalBytes > COPY_CONFIRM_BYTES && !window.confirm('Copy more than 10 MiB of saved output to the clipboard?')) return;
    if (loadingAction) return;
    setLoadingAction('copy');
    setLoadError(false);
    setActionStatus(null);
    try {
      const chunks: string[] = [];
      let offset = 0;
      while (offset < totalBytes) {
        const range = await readHarnessArtifactRange(artifactId, offset, OUTPUT_RANGE_BYTES);
        chunks.push(decodeBase64Text(range.dataBase64));
        if (range.byteCount === 0) break;
        offset += range.byteCount;
      }
      await navigator.clipboard.writeText(chunks.join(''));
      setActionStatus('Copied');
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  const saveCopy = async (): Promise<void> => {
    if (loadingAction) return;
    setLoadingAction('save');
    setLoadError(false);
    setActionStatus(null);
    try {
      const saved = await saveHarnessArtifactCopy(artifactId, artifactFileName(label, mediaType));
      if (saved) setActionStatus('Copy saved');
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  const openLocal = async (): Promise<void> => {
    if (loadingAction) return;
    setLoadingAction('open');
    setLoadError(false);
    try {
      await openHarnessArtifactLocal(artifactId);
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  return {
    presentation,
    text,
    rangeOffset,
    loadedBytes,
    totalBytes,
    expanded,
    setExpanded,
    loadingAction,
    loadError,
    actionStatus,
    imageSource,
    loadRange,
    copyText,
    saveCopy,
    openLocal,
    canPreviewImage: presentation === 'image'
      && complete
      && totalBytes > 0
      && totalBytes <= MAX_IMAGE_PREVIEW_BYTES,
  };
}
