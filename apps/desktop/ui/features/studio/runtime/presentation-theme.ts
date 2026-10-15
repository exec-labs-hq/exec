import { parseDisplayableColor } from "@exec-studio/scene-graph/color";
import type { CanvasPresentationTheme } from "@exec-studio/input";

/** Exec CSS owns the palette; the browser resolves aliases and color-mix. */
export function createPresentationTheme(onChange: () => void, onError: (error: unknown) => void) {
  function resolve() {
    const probe = document.createElement("span");
    probe.style.visibility = "hidden";
    document.body.append(probe);
    const root = getComputedStyle(document.documentElement);
    function color(token: string) {
      if (!root.getPropertyValue(token).trim())
        throw new Error(`Canvas theme token is unavailable: ${token}`);
      probe.style.color = `var(${token})`;
      const parsed = parseDisplayableColor(getComputedStyle(probe).color);
      if (!parsed)
        throw new Error(`Canvas theme color is unavailable: ${token}`);
      return parsed;
    }
    try {
      return {
        floor: { ...color("--canvas-floor"), a: 0 },
        rulers: {
          background: color("--card"),
          tick: color("--border-strong"),
          text: color("--muted-foreground"),
          label: color("--primary-foreground"),
        },
      };
    } finally {
      probe.remove();
    }
  }
  // Validate before a mounted renderer can read this getter inside RAF.
  let cached: CanvasPresentationTheme = resolve();
  const observer = new MutationObserver(() => {
    try {
      const next = resolve();
      cached = next;
      onChange();
    } catch (error) {
      // The feature failure owner pauses/shows recovery; retain the last valid
      // presentation until it retires this mount, without inventing a palette.
      onError(error);
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "style", "class"],
  });
  return {
    getPresentationTheme() {
      return cached;
    },
    dispose() {
      observer.disconnect();
    },
  };
}
