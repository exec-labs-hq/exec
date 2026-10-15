import type { CanvasInputController } from '@exec-studio/input';

/** This is the one mounted pair retained by its project session. */
export function createProjectInputOwner(isLive: () => boolean) {
  type Size = { width: number; height: number };
  let size: Size = { width: 0, height: 0 };
  let current: { input: CanvasInputController; retireSurface: () => void; getViewportSize: () => Size } | null = null;
  const viewportSize = () => {
    const measured = current?.getViewportSize();
    if (measured && Number.isFinite(measured.width) && Number.isFinite(measured.height)
      && measured.width > 0 && measured.height > 0) size = measured;
    return size;
  };
  const retire = () => {
    const owned = current;
    viewportSize();
    current = null;
    owned?.retireSurface();
  };
  return {
    registerInput(input: CanvasInputController, retireSurface: () => void, getViewportSize: () => Size): () => void {
      if (!isLive()) { retireSurface(); return () => {}; }
      const pair = { input, retireSurface, getViewportSize };
      const previous = current;
      // Ordinary replacement closes the prior live edit before retirement.
      previous?.input.settleInteractions();
      if (!isLive()) { retireSurface(); return () => {}; }
      current = pair;
      viewportSize();
      previous?.retireSurface();
      return () => { if (current === pair) { viewportSize(); current = null; } };
    },
    settle(): void { if (isLive()) current?.input.settleInteractions(); },
    viewportSize,
    retire,
  };
}
