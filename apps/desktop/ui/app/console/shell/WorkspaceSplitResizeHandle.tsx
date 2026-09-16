import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { useEffect, useRef } from 'react';
import type { WorkspaceSplitBounds } from '../../../features/workspace/tabs/model/selectWorkspaceLayout.js';

interface WorkspaceSplitResizeHandleProps {
  width: number;
  bounds: WorkspaceSplitBounds;
  onRequestWidth: (width: number) => void;
}

/** Physical split boundary. The Workspace layout remains the width owner. */
export function WorkspaceSplitResizeHandle({ width, bounds, onRequestWidth }: WorkspaceSplitResizeHandleProps): React.JSX.Element {
  const synchronizing = useRef(false);
  const split = useResizable({
    defaultSize: width,
    minSizePx: bounds.min,
    maxSizePx: bounds.max,
    onSizeChange: (requested) => { if (!synchronizing.current) onRequestWidth(requested); },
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
