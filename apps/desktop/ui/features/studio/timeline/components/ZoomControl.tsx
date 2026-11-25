import { Tooltip } from '@astryxdesign/core/Tooltip';
import { IconAction } from '../../../../components/IconAction.js';
import { ZoomInGlyph, ZoomOutGlyph } from '../../../../components/icons/index.js';
import { sliderToZoom, zoomToSlider } from '../model/zoom.js';

const STEPS = 100;

export interface ZoomControlProps {
  readonly pxPerFrame: number;
  readonly onZoomSet: (pxPerFrame: number) => void;
  readonly onZoomStep: (factor: number) => void;
  readonly onZoomFit: () => void;
}

/** Out, a slim slider, in, and Fit: the zoom a person reaches for constantly, kept on the bar in a wide dock. */
export function ZoomControl({ pxPerFrame, onZoomSet, onZoomStep, onZoomFit }: ZoomControlProps) {
  return (
    <div role="group" aria-label="Timeline zoom" className="flex shrink-0 items-center gap-1">
      <IconAction size="compact" label="Zoom timeline out" tooltip="Zoom out (-)" icon={ZoomOutGlyph} onClick={() => onZoomStep(0.8)} />
      <input
        type="range"
        aria-label="Timeline zoom level"
        min={0}
        max={STEPS}
        value={Math.round(zoomToSlider(pxPerFrame) * STEPS)}
        onChange={(event) => onZoomSet(sliderToZoom(Number(event.target.value) / STEPS))}
        className="h-6 w-24 cursor-pointer appearance-none rounded-pill bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring/70 [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-pill [&::-webkit-slider-runnable-track]:bg-muted [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-pill [&::-webkit-slider-thumb]:bg-foreground [&::-webkit-slider-thumb]:shadow-floating"
      />
      <IconAction size="compact" label="Zoom timeline in" tooltip="Zoom in (+)" icon={ZoomInGlyph} onClick={() => onZoomStep(1.25)} />
      <Tooltip content="Fit the cut to the view" hasHoverIndication={false}>
        <button
          type="button"
          aria-label="Fit timeline"
          onClick={onZoomFit}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-compact-control bg-muted px-2 type-caption text-foreground interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Fit
        </button>
      </Tooltip>
    </div>
  );
}
