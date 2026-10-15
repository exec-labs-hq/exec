import { useMemo } from "react";
import type { ProjectDoc } from "@exec-studio/sync";
import { resolveGenerationTheme } from "../components/overlay/generation-theme.js";
import { createGenerationOverlayOwner, type GenerationOverlayOwner } from "./generation-overlay-owner.js";

/** One presentation owner per replica project; null until the project is ready. */
export function useGenerationOverlay(project: ProjectDoc | null): GenerationOverlayOwner | null {
  return useMemo(
    () => (project ? createGenerationOverlayOwner(project, resolveGenerationTheme) : null),
    [project],
  );
}
