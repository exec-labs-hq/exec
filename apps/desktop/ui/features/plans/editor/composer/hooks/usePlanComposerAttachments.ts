import { useCallback } from 'react';

import {
  extractPathsFromDataTransfer,
  extractPathsFromText,
} from '../../../../conversations/composer/attachments/public.js';

/** Keeps attachment path detection identical for native drops, DOM drops, typing, and paste. */
export function usePlanComposerAttachments({
  expand,
  onAddAttachments,
  onValueChange,
  setDragOver,
}: {
  expand: () => void;
  onAddAttachments?: (paths: string[]) => void;
  onValueChange: (next: string) => void;
  setDragOver: (over: boolean) => void;
}) {
  const handleAddAttachments = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    onAddAttachments?.(paths);
    expand();
  }, [expand, onAddAttachments]);

  const handleDragOver = useCallback((event: React.DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  }, [setDragOver]);

  const handleDragLeave = useCallback((event: React.DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false);
  }, [setDragOver]);

  const handleDrop = useCallback((event: React.DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDragOver(false);
    const paths = extractPathsFromDataTransfer(event.dataTransfer);
    if (paths.length > 0) {
      handleAddAttachments(paths);
      return;
    }
    const plain = event.dataTransfer.getData('text/plain');
    if (plain && plain.trim() && plain.trim().includes('/') && !plain.includes('\n')) {
      const candidate = plain.trim().replace(/^['"]|['"]$/g, '');
      if (candidate.includes('/')) handleAddAttachments([candidate]);
    }
  }, [handleAddAttachments, setDragOver]);

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const plain = event.clipboardData?.getData('text/plain') ?? '';
    if (!plain) return;
    const trimmed = plain.trim();
    const looksLikeSinglePath = (trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('file://'))
      && trimmed.includes('/')
      && !trimmed.includes('\n')
      && trimmed.length > 2
      && trimmed.length < 4096;
    if (!looksLikeSinglePath) return;
    const { paths } = extractPathsFromText(trimmed);
    const effective = paths.length > 0 ? paths : [trimmed.replace(/^['"]|['"]$/g, '').trim()];
    const valid = effective.filter((candidate) => candidate.includes('/'));
    if (valid.length === 0) return;
    event.preventDefault();
    handleAddAttachments(valid);
  }, [handleAddAttachments]);

  const handleValueChange = useCallback((next: string) => {
    const { paths, remaining } = extractPathsFromText(next);
    if (paths.length > 0) {
      handleAddAttachments(paths);
      onValueChange(remaining);
      return;
    }
    onValueChange(next);
  }, [handleAddAttachments, onValueChange]);

  return {
    handleAddAttachments,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handlePaste,
    handleValueChange,
  };
}
