import { figFormat } from "@exec-studio/core/io";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { resolveExportTarget } from "./export-target";
import { loadMedia } from "./media";

/** The blob exchange carries at most this many bytes, so a larger archive could never reach native. */
export const FIG_MAX_BYTES = 128 * 1024 * 1024;

/**
 * A Figma `.fig` archive of the selected layers and everything they reference (images, styles,
 * variables, component sources). Images load first, as a screenshot does, so no fill is exported
 * as a missing reference. Nothing here mutates the canvas.
 */
export async function exportFig(
  session: ProjectSession,
  args: { nodeIds: string[] },
) {
  const target = resolveExportTarget(session, args);
  await loadMedia(session);
  session.assertLive();
  const result = await figFormat.exportContent!({
    graph: session.editor.graph,
    target,
  });
  session.assertLive();
  if (!(result.data instanceof Uint8Array))
    throw new HostError("unavailable", "Canvas export is unavailable.");
  if (result.data.length > FIG_MAX_BYTES)
    throw new HostError("too_large", "This selection is too large to export.");
  return {
    fig: Buffer.from(result.data).toString("base64"),
    bytes: result.data.length,
  };
}
