import { useEffect, type RefObject } from 'react';

interface TauriDropPayload {
  type: string;
  paths?: string[];
}

/** Subscribes a visible Composer to native drag-drop events, with DOM drop as fallback. */
export function useTauriFileDrop(
  onPaths: (paths: string[]) => void,
  onDragOverChange?: (over: boolean) => void,
  composerRef?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
    let unlisten: (() => void) | undefined;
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
    const attach = async (): Promise<void> => {
      try {
        const webviewMod = await import('@tauri-apps/api/webviewWindow').catch(() => null);
        const windowMod = await import('@tauri-apps/api/window').catch(() => null);
        const eventMod = await import('@tauri-apps/api/event').catch(() => null);
        if (webviewMod?.getCurrentWebviewWindow) {
          const nextUnlisten = await webviewMod.getCurrentWebviewWindow().onDragDropEvent((event) => {
            handle((event as unknown as { payload: TauriDropPayload }).payload);
          });
          if (!cancelled) unlisten = nextUnlisten;
          return;
        }
        if (windowMod?.getCurrentWindow) {
          const currentWindow = windowMod.getCurrentWindow() as unknown as {
            onDragDropEvent: (callback: (event: unknown) => void) => Promise<() => void>;
          };
          const nextUnlisten = await currentWindow.onDragDropEvent((event) => {
            handle((event as { payload: TauriDropPayload }).payload);
          });
          if (!cancelled) unlisten = nextUnlisten;
          return;
        }
        if (eventMod?.listen) {
          const unlistenDrop = await eventMod.listen<{ paths: string[] }>('tauri://drag-drop', (event) => handle({ type: 'drop', paths: event.payload.paths }));
          const unlistenOver = await eventMod.listen('tauri://drag-over', () => handle({ type: 'over' }));
          const unlistenEnter = await eventMod.listen('tauri://drag-enter', () => handle({ type: 'enter' }));
          const unlistenLeave = await eventMod.listen('tauri://drag-leave', () => handle({ type: 'leave' }));
          if (!cancelled) unlisten = () => { unlistenDrop(); unlistenOver(); unlistenEnter(); unlistenLeave(); };
          else { unlistenDrop(); unlistenOver(); unlistenEnter(); unlistenLeave(); }
        }
      } catch {
        // Browser preview and unavailable native APIs retain DOM drop behavior.
      }
    };
    void attach();
    return () => { cancelled = true; unlisten?.(); };
  }, [onPaths, onDragOverChange]);
}
