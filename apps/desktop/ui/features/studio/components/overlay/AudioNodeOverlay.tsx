import { useEffect, useRef } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import { useEditorRevision } from '../../runtime/useEditorRevision.js';
import { useNodeAudio } from '../../runtime/useNodeAudio.js';

export function formatAudioDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Lightweight DOM playback pill rendered over selected or hovered audio nodes on the active page.
 * Uses the single shared `<audio>` element from `useNodeAudio` and stops on selection change or unmount.
 */
export function AudioNodeOverlay({
  editor,
  projectId,
}: {
  editor: Editor;
  projectId: string;
}): React.JSX.Element | null {
  useEditorRevision(editor);
  const audio = useNodeAudio(projectId);

  const selectedIds = [...editor.state.selectedIds];
  const selectionKey = selectedIds.join('\u0000');
  const prevSelectionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const prev = prevSelectionKeyRef.current;
    prevSelectionKeyRef.current = selectionKey;
    if (!audio.playingNodeId) return;
    const playingIsSelected = selectedIds.includes(audio.playingNodeId);
    if (
      (selectedIds.length > 0 && !playingIsSelected)
      || (prev !== null && prev !== selectionKey && !playingIsSelected)
    ) {
      audio.stop();
    }
  }, [audio, selectedIds, selectionKey]);

  const hoveredId = editor.state.hoveredNodeId;
  const candidateId =
    selectedIds.length === 1
      ? selectedIds[0]
      : hoveredId ?? audio.playingNodeId ?? undefined;
  const node = candidateId ? editor.graph.getNode(candidateId) : undefined;
  if (!node || node.media?.kind !== 'audio') {
    return null;
  }

  const abs = editor.graph.getAbsolutePosition(node.id);
  const { panX, panY, zoom } = editor.state;
  const left = Math.round(abs.x * zoom + panX + 8);
  const top = Math.round(abs.y * zoom + panY + 8);

  if (node.media.pending === true || !node.media.hash || !node.media.ext) {
    return (
      <div
        style={{ transform: `translate(${left}px, ${top}px)` }}
        className="pointer-events-none absolute left-0 top-0 z-10 flex items-center gap-1.5 rounded-sm border border-border bg-floating-panel px-2 py-1 type-caption text-muted-foreground shadow-floating"
      >
        <span>Generating audio...</span>
      </div>
    );
  }

  const { hash, ext, durationMs, trimOutMs, fadeOutMs } = node.media;
  const effectiveDurationMs = trimOutMs ?? durationMs;
  const isPlaying = audio.playingNodeId === node.id;

  return (
    <div
      style={{ transform: `translate(${left}px, ${top}px)` }}
      className="pointer-events-auto absolute left-0 top-0 z-10 flex items-center gap-1.5 rounded-sm border border-border bg-floating-panel px-2 py-1 type-caption text-foreground shadow-floating"
    >
      <button
        type="button"
        aria-label={isPlaying ? `Pause ${node.name}` : `Play ${node.name}`}
        onClick={(ev) => {
          ev.stopPropagation();
          void audio.toggle({
            nodeId: node.id,
            hash,
            ext,
            durationMs,
            trimOutMs,
            fadeOutMs,
          });
        }}
        className="rounded-sm px-1.5 py-0.5 font-medium text-foreground transition-colors duration-(--duration-fast) interactive-surface"
      >
        {isPlaying ? 'Pause' : 'Play'}
      </button>
      <span className="tabular-nums text-muted-foreground">
        {formatAudioDuration(effectiveDurationMs)}
      </span>
    </div>
  );
}
