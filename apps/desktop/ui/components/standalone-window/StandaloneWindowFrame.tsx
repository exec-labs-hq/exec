import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { BackGlyph } from '../icons/index.js';
import {
  isWindowFullscreen,
  onWindowResized,
  startWindowDragging,
  toggleWindowMaximize,
} from '../../platform/tauri/window.js';

interface StandaloneWindowFrameProps {
  /** Centered window title, in the same place as the console's title bar. */
  title: string;
  /** Called by the back button; moves the content back into the workspace. */
  onReturn: () => void;
  children: ReactNode;
}

/**
 * Chrome shared by every surface Exec pops out of the workspace: a title bar
 * matching the console, a "Return to workspace" button, and a main region pinned to
 * the viewport so the content fills the window.
 */
export function StandaloneWindowFrame({
  title,
  onReturn,
  children,
}: StandaloneWindowFrameProps): React.JSX.Element {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    void isWindowFullscreen().then(setIsFullscreen);
    const unlisten = onWindowResized(() => {
      void isWindowFullscreen().then(setIsFullscreen);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const handleMouseDown = useCallback((event: React.MouseEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    if (event.detail === 2) {
      void toggleWindowMaximize();
    } else {
      void startWindowDragging();
    }
  }, []);

  return (
    <>
      <header
        data-tauri-drag-region
        onMouseDown={handleMouseDown}
        onDoubleClick={toggleWindowMaximize}
        className={
          'win-nav fixed inset-x-0 top-0 z-[80] flex h-9 items-center border-b border-border bg-sidebar/95 pr-2 backdrop-blur-xl select-none ' +
          (isFullscreen ? 'pl-2' : 'pl-[80px]')
        }
      >
        <div className="flex items-center gap-1">
          <Tooltip content="Return to workspace" hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
              aria-label="Return to workspace"
              onClick={onReturn}
            >
              <Icon icon={BackGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>
        <div className="pointer-events-none absolute left-1/2 z-10 max-w-[44vw] -translate-x-1/2 truncate text-center text-[12px] font-medium text-muted-foreground">
          {title}
        </div>
      </header>

      {/* #root is the console's three-column grid, whose columns add up to a width a narrow window
          does not have. Pinning the main region to the viewport takes it out of that grid, so the
          content always fills the window, at any size. console.css still clears the title bar. */}
      <main className="fixed inset-0 flex flex-col overflow-hidden bg-background">
        {children}
      </main>
    </>
  );
}
