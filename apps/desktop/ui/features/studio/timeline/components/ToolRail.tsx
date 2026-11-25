import { IconAction } from '../../../../components/IconAction.js';
import { MicGlyph, MotionGlyph, MusicGlyph, OrderedListGlyph, PreviewGlyph } from '../../../../components/icons/index.js';

/** What the rail does; the dock owns which left panel is showing. */
export interface ToolRailActions {
  readonly onShowMedia: () => void;
  readonly onShowMotion: () => void;
  readonly onShowStoryboard?: (() => void) | undefined;
  readonly onGenerateAudio?: ((kind: 'music' | 'voice') => void) | undefined;
}

/**
 * A slim rail at the left edge, the way a pro editor lists its sources: Media and Motion each open or close the panel beside it,
 * and Music and Voice go straight to generating that track. Each is also in the Add menu; the rail keeps them in reach.
 */
export function ToolRail({ motionOpen, assetsOpen, storyboardOpen = false, onShowMedia, onShowMotion, onShowStoryboard, onGenerateAudio }: ToolRailActions & { readonly motionOpen: boolean; readonly assetsOpen: boolean; readonly storyboardOpen?: boolean }) {
  return (
    <nav aria-label="Sources" data-testid="timeline-tool-rail"
      className="flex w-11 shrink-0 flex-col items-center gap-1.5 border-r border-border bg-canvas-panel py-3 select-none">
      <IconAction size="default" tone={assetsOpen ? 'active' : 'default'} ariaPressed={assetsOpen} label="Media" tooltip="Media" icon={PreviewGlyph} onClick={onShowMedia} />
      <IconAction size="default" tone={motionOpen ? 'active' : 'default'} ariaPressed={motionOpen} label="Motion" tooltip="Motion graphics" icon={MotionGlyph} onClick={onShowMotion} />
      {onShowStoryboard && (
        <IconAction size="default" tone={storyboardOpen ? 'active' : 'default'} ariaPressed={storyboardOpen} label="Storyboard" tooltip="Storyboard" icon={OrderedListGlyph} onClick={onShowStoryboard} />
      )}
      {onGenerateAudio && (
        <>
          <span aria-hidden className="my-1 h-px w-5 bg-border" />
          <IconAction size="default" label="Generate music" tooltip="Generate music" icon={MusicGlyph} onClick={() => onGenerateAudio('music')} />
          <IconAction size="default" label="Generate voice" tooltip="Generate voice" icon={MicGlyph} onClick={() => onGenerateAudio('voice')} />
        </>
      )}
    </nav>
  );
}
