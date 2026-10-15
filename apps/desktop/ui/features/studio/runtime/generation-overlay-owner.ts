import type { ProjectDoc } from "@exec-studio/sync";
import type { GenerationOverlay, GenerationOverlayTheme } from "@exec-studio/core/canvas";
import { generationItems } from "../components/overlay/generation-items.js";
import { retryTargets, type RetryTarget } from "../components/overlay/retry-targets.js";

export interface GenerationOverlayOwner {
  /** Read once per frame by the renderer; null when nothing is drawn. */
  getGenerationOverlay: () => GenerationOverlay | null;
  /** Failed requests that may offer Try again; read by the HTML button layer. */
  getRetryTargets: () => RetryTarget[];
  /** Calls `repaint` whenever a request changes; returns the unsubscribe. */
  subscribe: (repaint: () => void) => () => void;
}

/**
 * Presentation-only owner. It watches the replica's generation records, remembers when each
 * request was first seen open and first seen done (the frame clock for the sweep and the fade),
 * and never writes the document. It retains at most one timestamp per live request.
 */
export function createGenerationOverlayOwner(
  project: ProjectDoc,
  resolveTheme: () => GenerationOverlayTheme,
  now: () => number = () => performance.now(),
): GenerationOverlayOwner {
  const started = new Map<string, number>();
  const finished = new Map<string, number>();
  let theme: GenerationOverlayTheme | null = null;

  const startedAt = (id: string) => {
    let at = started.get(id);
    if (at === undefined) started.set(id, (at = now()));
    return at;
  };
  function observe() {
    for (const [id, record] of project.generations) {
      const state = record.get("state");
      if ((state === "pending" || state === "running") && !started.has(id)) started.set(id, now());
      if (state === "done" && started.has(id) && !finished.has(id)) finished.set(id, now());
    }
    for (const id of [...started.keys()]) if (!project.generations.has(id)) {
      started.delete(id);
      finished.delete(id);
    }
  }
  observe();
  return {
    getGenerationOverlay() {
      const items = generationItems(project, finished, startedAt);
      if (items.length === 0) return null;
      theme ??= resolveTheme();
      return { items, theme };
    },
    getRetryTargets: () => retryTargets(project),
    subscribe(repaint) {
      const handler = () => {
        observe();
        theme = null; // re-resolve tokens, so a theme change is picked up with the next request change
        repaint();
      };
      project.generations.observeDeep(handler);
      return () => project.generations.unobserveDeep(handler);
    },
  };
}
