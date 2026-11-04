import { useRef } from 'react';

import { PANEL_DIVIDER_WIDTH, PANEL_MAX_WIDTH, PANEL_MIN_WIDTH } from '../model/resource-panel-geometry.js';

const KEY_STEP = 16;

/** The one visual divider. Dragging or arrow keys change only the preferred width. */
export function ResourcePanelDivider({ panelWidth, onResize }: { panelWidth: number; onResize: (width: number) => void }): React.JSX.Element {
  const drag = useRef<{ x: number; width: number } | null>(null);
  return (
    <div role="separator" aria-orientation="vertical" aria-label="Resize resources" tabIndex={0}
      aria-valuemin={PANEL_MIN_WIDTH} aria-valuemax={PANEL_MAX_WIDTH} aria-valuenow={panelWidth}
      style={{ width: PANEL_DIVIDER_WIDTH }}
      className="relative shrink-0 cursor-col-resize bg-border outline-none before:absolute before:inset-y-0 before:-left-1 before:-right-1 before:content-[''] focus-visible:bg-ring"
      onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); drag.current = { x: event.clientX, width: panelWidth }; }}
      onPointerMove={(event) => { if (drag.current) onResize(drag.current.width - (event.clientX - drag.current.x)); }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); onResize(panelWidth + KEY_STEP); }
        if (event.key === 'ArrowRight') { event.preventDefault(); onResize(panelWidth - KEY_STEP); }
      }} />
  );
}
