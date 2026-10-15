import { fontManager } from "@exec-studio/core/text/fonts";
import {
  studioFontBytes,
  studioFontsList,
} from "../../../platform/tauri/studio/fonts.js";
import type { StudioFontFamily } from "../../../platform/tauri/studio/contracts.js";
import { decode } from "./project-bytes.js";

export type HostFontLoader = NonNullable<
  Parameters<typeof fontManager.setHostFontLoader>[0]
>;

/** Existing native face ceiling; larger faces are treated as unavailable. */
export const MAX_FONT_FACE_BYTES = 8 * 1024 * 1024;
const MAX_FONT_BASE64 = Math.ceil(MAX_FONT_FACE_BYTES / 3) * 4;

/**
 * Adapts the native font catalog to the copied font manager port. Only the
 * catalog promise is cached, for this account owner; a failed list is not.
 */
export function createStudioFontLoader(isCurrent: () => boolean): HostFontLoader {
  let catalog: Promise<readonly StudioFontFamily[]> | null = null;
  const families = () => {
    if (!catalog) {
      const listing = studioFontsList().then((result) => result.families);
      catalog = listing;
      listing.catch(() => {
        if (catalog === listing) catalog = null;
      });
    }
    return catalog;
  };
  return async (family, style) => {
    if (!isCurrent()) return null;
    let known: readonly StudioFontFamily[];
    try {
      known = await families();
    } catch {
      return null;
    }
    if (!isCurrent()) return null;
    const face = known
      .find((entry) => entry.family === family)
      ?.styles.find((entry) => entry.name === style);
    if (!face) return null;
    const result = await studioFontBytes({ font_id: face.fontId });
    if (!isCurrent() || result.bytes.length > MAX_FONT_BASE64) return null;
    const bytes = decode(result.bytes);
    if (bytes.byteLength > MAX_FONT_FACE_BYTES) return null;
    return bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
  };
}

let installed: HostFontLoader | null = null;

/** The provider owns this exact loader and removes only that loader. */
export function installStudioFontLoader(isCurrent: () => boolean): () => void {
  const loader = createStudioFontLoader(isCurrent);
  installed = loader;
  fontManager.setHostFontLoader(loader);
  return () => {
    if (installed !== loader) return;
    installed = null;
    fontManager.setHostFontLoader(null);
  };
}
