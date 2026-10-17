import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { useCallback, useEffect, useRef } from 'react';
import type { WorkspaceSplitBounds } from '../../../features/workspace/tabs/model/selectWorkspaceLayout.js';

interface WorkspaceSplitResizeHandleProps {
  width: number;
  bounds: WorkspaceSplitBounds;
  onRequestWidth: (width: number) => void;
}

/** Physical split boundary. The Workspace layout remains the width owner. */
export function WorkspaceSplitResizeHandle({ width, bounds, onRequestWidth }: WorkspaceSplitResizeHandleProps): React.JSX.Element {
  const synchronizing = useRef(false);
  const frame = useRef(0);
  const pendingWidth = useRef(0);
  // Pointer events can outpace the display. Committing the latest width once per
  // frame keeps the workspace re-rendering at most at the refresh rate.
  const requestWidth = useCallback((requested: number): void => {
    pendingWidth.current = requested;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      onRequestWidth(pendingWidth.current);
    });
  }, [onRequestWidth]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const split = useResizable({
    defaultSize: width,
    minSize: bounds.min,
    maxSize: bounds.max,
    onSizeChange: (requested) => { if (!synchronizing.current) requestWidth(requested); },
  });
  useEffect(() => {
    if (split.size === width) return;
    synchronizing.current = true;
    split.resize(width);
    synchronizing.current = false;
  }, [split, width]);
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const resizable = split.props;
    const step = event.shiftKey ? 50 : 10;
    let delta: number | null = null;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowDown': delta = step; break;
      case 'ArrowLeft': case 'ArrowUp': delta = -step; break;
      case 'Home': delta = resizable._minSizePx - resizable._size; break;
      case 'End': delta = resizable._maxSizePx - resizable._size; break;
      default: return;
    }
    event.preventDefault();
    resizable._onResizeStart();
    resizable._onResizeMove(delta);
    resizable._onResizeEnd();
  };
  return <ResizeHandle direction="horizontal" hasDivider isAlwaysVisible pillPlacement="center" label="Resize workspace split" resizable={split.props} onKeyDown={handleKeyDown} />;
}
