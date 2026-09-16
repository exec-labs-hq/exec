import { useEffect, useState } from 'react';

import { isWindowFullscreen, onWindowResized } from '../../../platform/tauri/window.js';

/** Tracks native fullscreen so the Console chrome clears macOS traffic lights. */
export function useFullscreenState(): boolean {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const sync = (): void => {
      void isWindowFullscreen().then(setIsFullscreen);
    };
    sync();
    void onWindowResized(sync).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  return isFullscreen;
}
