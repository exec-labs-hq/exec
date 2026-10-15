import { cell } from "../runtime";
import type { CanvasSurfaceHandle } from "../types";
import { createCanvasSurfaceManager } from "./lifecycle";
import { initializeCanvasSurface } from "./kit-loader";
import { createRulerVisibility } from "./overlays";
import { observeCanvasResize } from "./resize-observer";
import { createPresentationState } from "./presentation-theme";

export function createCanvasSurface(): CanvasSurfaceHandle {
  let mounted: { unmount: () => void; requestRender: () => void } | null = null;
  function unmount() {
    const previous = mounted;
    mounted = null;
    previous?.unmount();
  }
  return {
    mount(
      canvas,
      {
        ck,
        editor,
        colorSpace,
        getShowRulers,
        getOverlayObstacles,
        getPresentationTheme,
        getGenerationOverlay,
        onViewportResize,
        onPresented,
      },
    ) {
      unmount();
      let destroyed = false;
      const canvasRef = cell<HTMLCanvasElement | null>(canvas);
      const surface = createCanvasSurfaceManager({
        canvasRef,
        editor,
        options: {
          colorSpace,
          getOverlayObstacles,
          getGenerationOverlay,
          onViewportResize,
          onPresented,
          getRenderState: createPresentationState(editor, getPresentationTheme),
        },
        getCanvasKit: () => ck,
        isDestroyed: () => destroyed,
        shouldShowRulers: getShowRulers ?? createRulerVisibility(),
      });
      const cancelResize = observeCanvasResize({
        canvasRef,
        getCanvasKitValue: () => (destroyed ? null : ck),
        resizeCanvas: surface.resizeCanvas,
      });
      mounted = {
        requestRender: surface.markDirty,
        unmount() {
          destroyed = true;
          cancelResize();
          surface.destroy();
          canvasRef.value = null;
        },
      };
      initializeCanvasSurface(canvas, surface, () => destroyed);
    },
    unmount,
    requestRender() {
      mounted?.requestRender();
    },
  };
}
