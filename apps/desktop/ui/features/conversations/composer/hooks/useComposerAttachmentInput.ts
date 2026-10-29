import { useCallback, useState, type ClipboardEvent, type Dispatch, type DragEvent, type RefObject, type SetStateAction } from 'react';

import {
  createPastedTextAttachment,
  extractPathsFromDataTransfer,
  extractPathsFromText,
  MAX_ATTACHMENTS,
  mergeAttachments,
  mergePastedTextAttachment,
  removeAttachment,
  useTauriFileDrop,
  type PromptAttachment,
} from '../attachments/public.js';

interface UseComposerAttachmentInputOptions {
  attachments: readonly PromptAttachment[];
  composerRef: RefObject<HTMLFormElement | null>;
  expand: () => void;
  onClearSendError: () => void;
  onTextChanged: (text: string, extractedPaths: boolean) => void;
  setAttachments: Dispatch<SetStateAction<PromptAttachment[]>>;
  setText: Dispatch<SetStateAction<string>>;
}

/** Preserves path-first input and Tauri drop behavior for one composer draft. */
export function useComposerAttachmentInput({
  attachments,
  composerRef,
  expand,
  onClearSendError,
  onTextChanged,
  setAttachments,
  setText,
}: UseComposerAttachmentInputOptions) {
  const [dragOver, setDragOver] = useState(false);
  const handleTextChange = (next: string): void => {
    const { paths, remaining } = extractPathsFromText(next);
    if (paths.length > 0) {
      setAttachments((current) => mergeAttachments(current, paths));
      setText(remaining);
      onClearSendError();
      onTextChanged(remaining, true);
      return;
    }
    setText(next);
    onClearSendError();
    onTextChanged(next, false);
  };
  const handleDragOver = (event: DragEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  };
  const handleDragLeave = (event: DragEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false);
  };
  const handleDrop = (event: DragEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setDragOver(false);
    const paths = extractPathsFromDataTransfer(event.dataTransfer);
    if (paths.length > 0) {
      setAttachments((current) => mergeAttachments(current, paths));
      expand();
      return;
    }
    const plain = event.dataTransfer.getData('text/plain');
    if (plain && plain.trim() && plain.trim().includes('/') && !plain.includes('\n')) {
      const candidate = plain.trim().replace(/^['"]|['"]$/g, '');
      if (candidate.includes('/')) {
        setAttachments((current) => mergeAttachments(current, [candidate]));
        expand();
      }
    }
  };
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const plain = event.clipboardData?.getData('text/plain') ?? '';
    if (!plain) return;
    const trimmed = plain.trim();
    const looksLikeSinglePath = (trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('file://'))
      && trimmed.includes('/') && !trimmed.includes('\n') && trimmed.length > 2 && trimmed.length < 4096;
    if (looksLikeSinglePath) {
      const { paths } = extractPathsFromText(trimmed);
      const effective = paths.length > 0 ? paths : [trimmed.replace(/^['"]|['"]$/g, '').trim()];
      const valid = effective.filter((candidate) => candidate.includes('/'));
      if (valid.length > 0) {
        event.preventDefault();
        setAttachments((current) => mergeAttachments(current, valid));
        expand();
        return;
      }
    }
    const pastedTextAttachment = createPastedTextAttachment(plain);
    if (!pastedTextAttachment || attachments.length >= MAX_ATTACHMENTS) return;
    event.preventDefault();
    setAttachments((current) => mergePastedTextAttachment(current, pastedTextAttachment));
    expand();
  };
  const handleTauriDrop = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    setAttachments((current) => mergeAttachments(current, paths));
    expand();
  }, [expand, setAttachments]);
  const handleTauriDragOver = useCallback((over: boolean) => {
    setDragOver(over);
  }, []);
  useTauriFileDrop(handleTauriDrop, handleTauriDragOver, composerRef);

  return {
    addPaths: handleTauriDrop,
    dragOver,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handlePaste,
    handleTextChange,
    remove: (id: string): void => setAttachments((current) => removeAttachment(current, id)),
  };
}
