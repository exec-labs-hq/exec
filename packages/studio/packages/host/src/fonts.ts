import { fileURLToPath } from "node:url";
import { fontManager } from "@exec-studio/core/text/fonts";
import { readBytes } from "@exec-studio/project/files";
import { consumeFontManifest } from "./font-manifest";
import type { FontSetArgs } from "./font-schema";
export interface HostFontFile {
  fontId: string;
  file: string;
  family: string;
  style: string;
  faceIndex: number;
}
let fontDir: string | undefined;
let files: HostFontFile[] = [];
const assetDir = fileURLToPath(
  new URL(
    import.meta.url.endsWith("/host.mjs") ? "./fonts/" : "../../core/assets/",
    import.meta.url,
  ),
);
const bundled = new Set([
  "Inter-Regular.ttf",
  "Inter-Medium.ttf",
  "Inter-SemiBold.ttf",
  "Inter-Bold.ttf",
  "Inter-ExtraBold.ttf",
  "NotoNaskhArabic-Regular.ttf",
]);
async function bundledFont(file: string) {
  if (!bundled.has(file)) return null;
  const bytes = await readBytes(assetDir, file, 8 * 1024 * 1024, true);
  return bytes ? new Uint8Array(bytes).buffer : null;
}
export function configureFonts(dir?: string, manifest: HostFontFile[] = []) {
  fontDir = dir;
  files = manifest;
  fontManager.fetchBundledFont = async (url) => {
    if (!url.startsWith("/") || url.slice(1).includes("/"))
      throw new Error("Unknown bundled font");
    const data = await bundledFont(url.slice(1));
    if (!data) throw new Error("Bundled font is missing");
    return data;
  };
  fontManager.setOnlineFontProviders({
    google: false,
    fontsource: false,
    bunny: false,
    fontshare: false,
  });
  fontManager.setWebFontFetch(async () => {
    throw new Error("Canvas fonts are local only");
  });
  fontManager.setHostFontLoader(async (family, style) => {
    const entry = files.find(
      (item) => item.family === family && item.style === style,
    );
    if (entry && fontDir) {
      const bytes = await readBytes(fontDir, entry.file, 8 * 1024 * 1024);
      if (bytes) return new Uint8Array(bytes).buffer;
    }
    const basename =
      family === "Inter"
        ? `Inter-${style}.ttf`
        : family === "Noto Naskh Arabic" && style === "Regular"
          ? "NotoNaskhArabic-Regular.ttf"
          : undefined;
    if (!basename || !/^[A-Za-z-]+\.ttf$/.test(basename)) return null;
    return bundledFont(basename);
  });
}

export async function installFonts(args: FontSetArgs, assertLive: () => void) {
  const manifest =
    "manifest" in args
      ? await consumeFontManifest(args.fontDir, args.manifest, assertLive)
      : args;
  assertLive();
  configureFonts(args.fontDir, manifest.files);
}
