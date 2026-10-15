import { useEffect, useState } from "react";
import { studioFontsList } from "../../../platform/tauri/studio/fonts.js";
import type { StudioFontFamily } from "../../../platform/tauri/studio/contracts.js";
export type FontCatalogState =
  | { status: "loading" }
  | { status: "ready"; families: readonly StudioFontFamily[] }
  | { status: "unavailable" };
/**
 * The native font catalog (`studio_fonts_list`) for one mounted picker. The list is
 * fetched once on first use, never cached across mounts or accounts, and a late reply
 * after unmount is ignored. An unavailable list leaves the family field editable
 * (bundled/default fonts still work); see S8-MISSING-PORTS A4 for the shared owner.
 */
export function useFontCatalog(enabled: boolean): FontCatalogState {
  const [state, setState] = useState<FontCatalogState>({ status: "loading" });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    studioFontsList().then(
      (result) => {
        if (live) setState({ status: "ready", families: result.families });
      },
      () => {
        if (live) setState({ status: "unavailable" });
      },
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return state;
}
