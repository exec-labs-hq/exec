import { useEffect, useRef, useState } from 'react';
import type { CanvasPresentationTheme } from '@exec-studio/input';
import { createPresentationTheme } from './presentation-theme.js';

export interface PresentationThemeOwner {
  /** Last validated theme; null only before the first successful validation and after cleanup. Stable identity. */
  getPresentationTheme: () => CanvasPresentationTheme | null;
  /** The mounted surface registers its repaint request; unregistering clears only that exact callback. Stable identity. */
  registerRepaint: (repaint: () => void) => () => void;
}

interface OwnerState {
  theme: ReturnType<typeof createPresentationTheme> | null;
  repaint: (() => void) | null;
}

/**
 * The single owner of the existing presentation-theme observer, mounted by the always-present CanvasView
 * (loading, failed and missing panes included). `attempt` is CanvasView's explicit retry counter: the effect
 * retires the old observer and retries initial validation, with no automatic retry, timer or listener.
 * A later token failure is handled by the existing observer (last valid theme kept, `onError` called).
 */
export function usePresentationThemeOwner(
  onError: (error: unknown) => void,
  attempt: number,
): PresentationThemeOwner {
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const [owner] = useState(() => {
    const state: OwnerState = { theme: null, repaint: null };
    const api: PresentationThemeOwner & { readonly state: OwnerState } = {
      state,
      getPresentationTheme: () => state.theme?.getPresentationTheme() ?? null,
      registerRepaint: (repaint) => {
        state.repaint = repaint;
        return () => { if (state.repaint === repaint) state.repaint = null; };
      },
    };
    return api;
  });
  useEffect(() => {
    let theme: ReturnType<typeof createPresentationTheme>;
    try {
      theme = createPresentationTheme(() => owner.state.repaint?.(), error => errorRef.current(error));
    } catch (error) {
      errorRef.current(error); // initial validation failed: the existing failure path; retry creates a fresh observer
      return;
    }
    owner.state.theme = theme;
    return () => {
      if (owner.state.theme === theme) owner.state.theme = null;
      theme.dispose();
    };
  }, [owner, attempt]);
  return owner;
}
