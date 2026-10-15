import { fileURLToPath } from "node:url";

// The packaged host embeds the worker and its WASM interpreter as one string.
// Development builds the same entry point without producing source-tree output.
declare const __STUDIO_REALM_WORKER__: string | undefined;
let cached: Promise<string> | undefined;

export function workerBundle(): Promise<string> {
  return (cached ??= typeof __STUDIO_REALM_WORKER__ === "string"
    ? Promise.resolve(__STUDIO_REALM_WORKER__)
    : import("esbuild").then(async ({ build }) => {
        const result = await build({
          entryPoints: [
            fileURLToPath(new URL("./realm-worker.ts", import.meta.url)),
          ],
          bundle: true,
          write: false,
          platform: "node",
          format: "cjs",
          target: "node20",
          logLevel: "silent",
        });
        return result.outputFiles[0].text;
      }));
}
