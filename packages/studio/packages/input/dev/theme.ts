import { parseDisplayableColor } from "@exec-studio/scene-graph/color";
import type { CanvasPresentationTheme } from "../src/types";

/** Exec CSS owns the palette; the browser resolves aliases and color-mix. */
export function createHarnessTheme(onChange: () => void) {
  let cached: CanvasPresentationTheme | null = null;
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
        floor: color("--canvas-floor"),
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
  const observer = new MutationObserver(() => {
    cached = null;
    onChange();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "style", "class"],
  });
  return {
    getPresentationTheme() {
      return (cached ??= resolve());
    },
    dispose() {
      observer.disconnect();
      cached = null;
    },
  };
}
