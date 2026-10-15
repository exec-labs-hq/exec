import type { GenerationOverlayTheme } from "@exec-studio/core/canvas";

/** Resolves a CSS token to the browser's computed color, so aliases and color-mix work. */
function resolveColor(probe: HTMLElement, token: string): string {
  probe.style.color = `var(${token})`;
  return getComputedStyle(probe).color;
}

function milliseconds(root: CSSStyleDeclaration, token: string): number {
  const value = Number.parseFloat(root.getPropertyValue(token));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Exec semantic tokens only (design 8.4): placeholder edge, selection wash, muted label,
 * destructive. Motion follows the sweep and medium duration tokens, which are 0 under reduced
 * motion, and the system preference as a second signal.
 */
export function resolveGenerationTheme(): GenerationOverlayTheme {
  const probe = document.createElement("span");
  probe.style.visibility = "hidden";
  document.body.append(probe);
  try {
    const root = getComputedStyle(document.documentElement);
    const sweepMs = milliseconds(root, "--duration-sweep");
    const fadeMs = milliseconds(root, "--duration-medium");
    const prefersReduced =
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    return {
      edge: resolveColor(probe, "--canvas-placeholder-edge"),
      wash: resolveColor(probe, "--canvas-selection-wash"),
      muted: resolveColor(probe, "--muted-foreground"),
      destructive: resolveColor(probe, "--destructive"),
      sweep: resolveColor(probe, "--canvas-placeholder-edge"),
      sweepMs,
      fadeMs,
      reducedMotion: prefersReduced || sweepMs === 0,
    };
  } finally {
    probe.remove();
  }
}
