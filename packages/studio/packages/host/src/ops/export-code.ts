import { jsxFormat, tailwindJSXFormat } from "@exec-studio/core/io";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { resolveExportTarget } from "./export-target";
import { loadMedia } from "./media";
import { mediaPathsFor } from "./media-path";

export async function exportCode(
  session: ProjectSession,
  args: {
    nodeId?: string;
    nodeIds?: string[];
    format: "jsx" | "tailwind";
    assets?: "inline" | "files";
  },
) {
  const target = resolveExportTarget(session, args);
  if (args.assets !== "files") {
    await loadMedia(session);
    session.assertLive();
  }
  const graph = session.editor.graph;
  const adapter = args.format === "jsx" ? jsxFormat : tailwindJSXFormat;
  // Resolve only paths actually used by the exporter, then verify their backing files before returning.
  const files = new Set<string>();
  const media = mediaPathsFor(session, true);
  const imageSource =
    args.assets === "files"
      ? (hash: string) => {
          const path = media.pathOf(hash);
          if (path) files.add(path);
          return path;
        }
      : undefined;
  const result = await adapter.exportContent!({ graph, target, imageSource });
  await media.verify();
  if (
    typeof result.data !== "string" ||
    Buffer.byteLength(result.data) > 8 * 1024 * 1024
  )
    throw new HostError("too_large", "Canvas code is too large to export.");
  return args.assets === "files"
    ? { code: result.data, assets: [...files] }
    : { code: result.data };
}
