import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { useEffect, useRef } from 'react';
import type { WorkspaceSplitBounds } from './workspace-split-resize.js';

interface WorkspaceSplitResizeHandleProps {
  width: number;
  bounds: WorkspaceSplitBounds;
  onRequestWidth: (width: number) => void;
}

/**
 * Keeps Astryx's interaction primitive at the physical boundary between the
 * two center panes while the Console remains the sole owner of the width.
 */
export function WorkspaceSplitResizeHandle({
  width,
  bounds,
  onRequestWidth,
}: WorkspaceSplitResizeHandleProps): React.JSX.Element {
  const synchronizing = useRef(false);
  const split = useResizable({
    defaultSize: width,
    minSizePx: bounds.min,
    maxSizePx: bounds.max,
    onSizeChange: (requested) => {
      if (!synchronizing.current) onRequestWidth(requested);
    },
  });

  // A container resize can tighten the maximum outside a pointer gesture.
  // Mirror the parent's safe value before the next interaction starts.
  useEffect(() => {
    if (split.size === width) return;
    synchronizing.current = true;
    split.resize(width);
    synchronizing.current = false;
  }, [split, width]);

  // The installed Astryx version places its key handler on the pointer-only
  // hit area. Forward its documented operations from the focusable separator.
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const resizable = split.props;
    const step = event.shiftKey ? 50 : 10;
    let delta: number | null = null;

    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        delta = step;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        delta = -step;
        break;
      case 'Home':
        delta = resizable._minSizePx - resizable._size;
        break;
      case 'End':
        delta = resizable._maxSizePx - resizable._size;
        break;
      default:
        return;
    }

    event.preventDefault();
    resizable._onResizeStart();
    resizable._onResizeMove(delta);
    resizable._onResizeEnd();
  };

  return (
    <ResizeHandle
      direction="horizontal"
      hasDivider
      isAlwaysVisible
      pillPlacement="center"
      label="Resize workspace split"
      resizable={split.props}
      onKeyDown={handleKeyDown}
    />
  );
}
