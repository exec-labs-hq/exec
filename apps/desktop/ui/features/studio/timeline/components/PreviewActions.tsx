import { useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Fps } from 'exec-video/model';
import { ExecBrandIcon } from '../../../../components/brand/ExecBrandIcon.js';
import { CheckGlyph, ClockGlyph } from '../../../../components/icons/index.js';
import { ChromeButton } from '../../components/chrome/ChromeButton.js';
import { buildAskAgentFramePrompt } from '../model/motion-prompt.js';
import { formatTimecode } from '../model/time-format.js';

const COPIED_MS = 1500;

/**
 * Two actions on the moment under the playhead, beneath the picture: ask the agent about this frame, or copy its
 * timecode to quote it elsewhere. Asking is offered only where there is a composer to ask in.
 */
export function PreviewActions({ frame, fps, onCompose }: {
  readonly frame: number; readonly fps: Fps; readonly onCompose?: ((prompt: string) => void) | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const timecode = formatTimecode(frame, fps);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => { void navigator.clipboard.writeText(timecode).then(() => setCopied(true), () => {}); };
  return (
    <div data-testid="timeline-preview-actions" className="mt-2 flex shrink-0 items-center gap-1 rounded-sm border border-border bg-canvas-panel px-1 py-0.5 select-none">
      {onCompose && (
        <ChromeButton size="barText" className="h-6 gap-1.5 type-micro" tooltip="Ask the agent about this frame"
          onClick={() => onCompose(buildAskAgentFramePrompt(timecode))}>
          <ExecBrandIcon size={16} />Ask agent
        </ChromeButton>
      )}
      <ChromeButton size="barText" className="h-6 gap-1.5 type-micro tabular-nums" aria-label="Copy timecode" tooltip="Copy timecode" onClick={copy}>
        <Icon icon={copied ? CheckGlyph : ClockGlyph} size="xsm" color="inherit" />{timecode}
      </ChromeButton>
    </div>
  );
}
