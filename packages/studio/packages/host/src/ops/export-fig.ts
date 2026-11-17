import { figFormat } from "@exec-studio/core/io";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { MAX_FIG_BYTES } from "../media-limits";
import { resolveExportTarget } from "./export-target";
import { loadMedia } from "./media";

/** Matches native `MAX_FIG_BYTES`; `MAX_EXCHANGE_BYTES` holds its Base64 envelope. */
export const FIG_MAX_BYTES = MAX_FIG_BYTES;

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
