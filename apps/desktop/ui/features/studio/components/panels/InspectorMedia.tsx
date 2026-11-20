import type { Editor } from '@exec-studio/core/editor';
import type { CanvasChromeProps } from '../../model/chrome.js';
import { mediaProvenance, mediaProvenanceLine } from '../../model/media-provenance.js';
import { selectedNodes } from '../../model/selection.js';
import { useNodeAudio } from '../../runtime/useNodeAudio.js';
import { ChromeButton } from '../chrome/ChromeButton.js';
import { formatAudioDuration } from '../overlay/AudioNodeOverlay.js';
import { SectionTitle } from './SectionTitle.js';

/**
 * Inspector section for a selected audio or video node (`node.media`).
 * Shows duration, playback control (for audio), provenance, and voice-reference prefill.
 */
export function InspectorMedia({
  editor,
  view,
  onFocusPrompt,
}: {
  editor: Editor;
} & Pick<CanvasChromeProps, 'view'> &
  Partial<Pick<CanvasChromeProps, 'onFocusPrompt'>>): React.JSX.Element | null {
  const projectId = String(view.project?.meta.get('id') ?? '');
  const audio = useNodeAudio(projectId || null);
  const nodes = selectedNodes(editor);
  const node = nodes.length === 1 ? nodes[0] : undefined;
  const media = node?.media;
  if (!node || !media) return null;

  const isAudio = media.kind === 'audio';
  const title = isAudio ? 'Audio' : 'Video';

  if (media.pending || !media.hash || !media.ext) {
    return (
      <section className="space-y-1.5 border-t border-border p-3" aria-label={title}>
        <SectionTitle>{title}</SectionTitle>
        <p className="type-caption text-muted-foreground">Generating {media.kind}...</p>
      </section>
    );
  }

  const effectiveMs = media.trimOutMs ?? media.durationMs;
  const provLine = view.project
    ? mediaProvenanceLine(mediaProvenance(view.project, media.hash, media.kind))
    : null;
  const isPlaying = isAudio && audio.playingNodeId === node.id;

  return (
    <section className="space-y-2 border-t border-border p-3" aria-label={title}>
      <SectionTitle>{title}</SectionTitle>
      <div className="flex items-center justify-between gap-2 type-caption text-muted-foreground">
        <span>Duration</span>
        <span className="tabular-nums text-foreground">{formatAudioDuration(effectiveMs)}</span>
      </div>
      {provLine && <p className="type-caption text-muted-foreground">{provLine}</p>}
      {isAudio && (
        <div className="flex flex-wrap gap-1">
          <ChromeButton
            tooltip={isPlaying ? 'Stop preview' : 'Preview audio'}
            aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
            onClick={() =>
              void audio.toggle({
                nodeId: node.id,
                hash: media.hash!,
                ext: media.ext!,
                durationMs: media.durationMs,
                trimOutMs: media.trimOutMs,
                fadeOutMs: media.fadeOutMs,
              })
            }
          >
            {isPlaying ? 'Pause' : 'Play'}
          </ChromeButton>
          {onFocusPrompt && (
            <ChromeButton
              tooltip="Use as voice reference"
              aria-label="Use as voice reference"
              onClick={() => onFocusPrompt({ kind: 'selection' })}
            >
              Voice ref
            </ChromeButton>
          )}
        </div>
      )}
    </section>
  );
}
