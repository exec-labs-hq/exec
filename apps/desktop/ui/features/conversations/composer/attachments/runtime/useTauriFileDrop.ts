import { useEffect, type RefObject } from 'react';
import { isPhysicalPointOverCanvas } from '../../../../../platform/tauri/drop-zones.js';

interface TauriDropPayload {
  type: string;
  paths?: string[];
  position?: { x: number; y: number };
}

interface ScaleAwareWindow {
  scaleFactor?: () => Promise<number>;
  onScaleChanged?: (cb: (event: { payload: { scaleFactor: number } }) => void) => Promise<() => void>;
}

export { isPhysicalPointOverCanvas as isPositionOverCanvasPane };

/** Subscribes a visible Composer to native drag-drop events, with DOM drop as fallback. */
export function useTauriFileDrop(
  onPaths: (paths: string[]) => void,
  onDragOverChange?: (over: boolean) => void,
  composerRef?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
    let unlistenDropEvents: (() => void) | undefined;
    let unlistenScale: (() => void) | undefined;
    let nativeScale: number | undefined;
    let cancelled = false;

    const isComposerVisible = (): boolean => {
      if (!composerRef) return true;
      const element = composerRef.current;
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return false;
      if (element.offsetParent === null) {
        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
      }
      let parent: HTMLElement | null = element.parentElement;
      while (parent) {
        if (parent.hasAttribute('hidden') || parent.style.display === 'none') return false;
        parent = parent.parentElement;
      }
      return true;
    };

    const handle = (payload: TauriDropPayload): void => {
      if (isPhysicalPointOverCanvas(payload.position, composerRef?.current, nativeScale)) {
        onDragOverChange?.(false);
        return;
      }
      if (!isComposerVisible()) {
        if (payload.type === 'leave' || payload.type === 'drop') onDragOverChange?.(false);
        return;
      }
      if (payload.type === 'enter' || payload.type === 'over') onDragOverChange?.(true);
      else if (payload.type === 'leave') onDragOverChange?.(false);
      else if (payload.type === 'drop') {
        onDragOverChange?.(false);
        if (payload.paths?.length) onPaths(payload.paths);
      }
    };

    const trackScale = async (win: ScaleAwareWindow | null): Promise<void> => {
      if (!win) return;
      if (typeof win.scaleFactor === 'function') {
        const current = await win.scaleFactor().catch(() => undefined);
        if (!cancelled && typeof current === 'number' && current > 0) nativeScale = current;
      }
      if (!cancelled && typeof win.onScaleChanged === 'function') {
        const stop = await win
          .onScaleChanged((event) => {
            const next = event.payload?.scaleFactor;
            if (typeof next === 'number' && next > 0) nativeScale = next;
          })
          .catch(() => undefined);
        if (stop) {
          if (!cancelled) unlistenScale = stop;
          else stop();
        }
      }
    };

    const attach = async (): Promise<void> => {
      try {
        const webviewMod = await import('@tauri-apps/api/webviewWindow').catch(() => null);
        const windowMod = await import('@tauri-apps/api/window').catch(() => null);
        const eventMod = await import('@tauri-apps/api/event').catch(() => null);
        if (webviewMod?.getCurrentWebviewWindow) {
          const current = webviewMod.getCurrentWebviewWindow();
          await trackScale(current as unknown as ScaleAwareWindow);
          const stop = await current.onDragDropEvent((event) => {
            handle((event as unknown as { payload: TauriDropPayload }).payload);
          });
          if (!cancelled) unlistenDropEvents = stop;
          else stop();
          return;
        }
        if (windowMod?.getCurrentWindow) {
          const current = windowMod.getCurrentWindow();
          await trackScale(current as unknown as ScaleAwareWindow);
          const typed = current as unknown as {
            onDragDropEvent: (callback: (event: unknown) => void) => Promise<() => void>;
          };
          const stop = await typed.onDragDropEvent((event) => {
            handle((event as { payload: TauriDropPayload }).payload);
          });
          if (!cancelled) unlistenDropEvents = stop;
          else stop();
          return;
        }
        if (eventMod?.listen) {
          const stopDrop = await eventMod.listen<{ paths: string[]; position?: { x: number; y: number } }>(
            'tauri://drag-drop',
            (event) => handle({ type: 'drop', paths: event.payload.paths, position: event.payload.position }),
          );
          const stopOver = await eventMod.listen<{ position?: { x: number; y: number } }>(
            'tauri://drag-over',
            (event) => handle({ type: 'over', position: event.payload?.position }),
          );
          const stopEnter = await eventMod.listen<{ position?: { x: number; y: number } }>(
            'tauri://drag-enter',
            (event) => handle({ type: 'enter', position: event.payload?.position }),
          );
          const stopLeave = await eventMod.listen('tauri://drag-leave', () => handle({ type: 'leave' }));
          const stopAll = () => {
            stopDrop();
            stopOver();
            stopEnter();
            stopLeave();
          };
          if (!cancelled) unlistenDropEvents = stopAll;
          else stopAll();
        }
      } catch {
        // Browser preview and unavailable native APIs retain DOM drop behavior.
      }
    };

    void attach();
    return () => {
      cancelled = true;
      unlistenDropEvents?.();
      unlistenScale?.();
    };
  }, [onPaths, onDragOverChange, composerRef]);
}
