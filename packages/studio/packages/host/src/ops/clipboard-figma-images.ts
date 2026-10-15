import { parseFigmaClipboard } from "@exec-studio/core/clipboard";
import { computeImageHash } from "@exec-studio/scene-graph";
import { createClipboardDecoder } from "./clipboard-decode";

type Paint = { image?: { hash?: Uint8Array | string; dataBlob?: number } };

/**
 * The copied Figma import keeps image references but not the bytes Exec's own copy embeds as
 * blobs. Recover exactly those bytes, accepting one only when its SHA-1 is the paint's hash.
 */
export async function embeddedFigmaImages(
  html: string,
): Promise<Map<string, Uint8Array>> {
  const images = new Map<string, Uint8Array>();
  if (!html.includes("(figma)")) return images;
  const parsed = await parseFigmaClipboard(html, createClipboardDecoder());
  if (!parsed) return images;
  for (const change of parsed.nodes) {
    for (const paint of ((change as { fillPaints?: Paint[] }).fillPaints ?? [])) {
      const { hash, dataBlob } = paint.image ?? {};
      if (hash === undefined || dataBlob === undefined) continue;
      const name = typeof hash === "string" ? hash : Buffer.from(hash).toString("hex");
      const bytes = parsed.blobs[dataBlob];
      if (bytes && !images.has(name) && computeImageHash(bytes) === name)
        images.set(name, bytes);
    }
  }
  return images;
}
