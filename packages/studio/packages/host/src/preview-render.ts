import { computeAllLayouts } from "@exec-studio/core/layout";
import { createProjectGraph } from "@exec-studio/sync";
import { screenshot } from "@exec-studio/tools";
import { loadMedia } from "./ops/media";
import { writePreview } from "./preview";
import type { ProjectSession } from "./session";

export async function renderPreview(session: ProjectSession) {
  await loadMedia(session);
  // Rendering awaits fonts and WASM. Give it a detached graph so later edits do
  // not change the thumbnail while its bounds and pixels are being computed.
  const graph = createProjectGraph(session.project);
  for (const [hash, bytes] of session.editor.graph.images)
    graph.images.set(hash, bytes);
  const pageId = session.project.pages.get(0);
  computeAllLayouts(graph, pageId);
  const result = await screenshot(graph, { pageId, maxSide: 1200 });
  await writePreview(session.dir, Buffer.from(result.png, "base64"));
}
