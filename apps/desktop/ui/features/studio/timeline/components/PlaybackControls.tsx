import { IconAction } from '../../../../components/IconAction.js';
import { NextFrameGlyph, PauseGlyph, PlayGlyph, PreviousFrameGlyph } from '../../../../components/icons/index.js';

interface PlaybackControlsProps {
  readonly playing: boolean;
  readonly scene?: boolean;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (delta: number) => void;
}

export function PlaybackControls({ playing, scene, onTogglePlay, onStepFrames }: PlaybackControlsProps) {
  const action = playing ? 'Pause' : 'Play';
  const label = scene ? `${action} scene` : action;
  return (
    <div role="group" aria-label={scene ? 'Scene playback' : 'Playback'} className="flex items-center gap-0.5 rounded-sm border border-border bg-card p-0.5 shadow-inset-hairline">
      <IconAction size="compact" label="Previous frame" tooltip="Previous frame (Left)" icon={PreviousFrameGlyph} onClick={() => onStepFrames(-1)} />
      <IconAction
        size="compact"
        tone={playing ? 'primary' : 'default'}
        className={playing ? '' : 'bg-muted/70 text-foreground'}
        label={label}
        tooltip={`${label} (Space)`}
        icon={playing ? PauseGlyph : PlayGlyph}
        onClick={onTogglePlay}
      />
      <IconAction size="compact" label="Next frame" tooltip="Next frame (Right)" icon={NextFrameGlyph} onClick={() => onStepFrames(1)} />
    </div>
  );
}
