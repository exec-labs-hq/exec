import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
let cached: Promise<string> | undefined;
export function realmBundle(): Promise<string> {
  return (cached ??= readFile(
    new URL("./realm.js", import.meta.url),
    "utf8",
  ).catch(async () => {
    const { build } = await import("esbuild");
    const result = await build({
      entryPoints: [
        fileURLToPath(new URL("./realm-entry.ts", import.meta.url)),
      ],
      bundle: true,
      write: false,
      platform: "browser",
      format: "iife",
      globalName: "StudioRealm",
      target: "es2022",
      tsconfig: fileURLToPath(
        new URL("../../../tsconfig.base.json", import.meta.url),
      ),
      logLevel: "silent",
      loader: { ".md": "text" },
    });
    return result.outputFiles[0].text;
  }));
}
