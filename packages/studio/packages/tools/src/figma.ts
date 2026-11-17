import { FigmaAPI } from "@exec-studio/core/figma-api";
import {
  headlessRenderNodes,
  createCanvasKitRasterCodec,
  initCanvasKit,
} from "@exec-studio/core/io/formats/raster";
import type { SceneGraph } from "@exec-studio/scene-graph";
import { localIcons } from "./icons";
export function createHeadlessFigma(graph: SceneGraph): FigmaAPI {
  const figma = new FigmaAPI(graph);
  figma.icons = localIcons;
  figma.exportImage = async (ids, options) => {
    const bytes = await headlessRenderNodes(
      graph,
      options.pageId ?? figma.currentPageId,
      ids,
      options,
    );
    if (bytes && bytes.byteLength > 100 * 1024 * 1024)
      throw new Error("Canvas image is too large");
    return bytes;
  };
  return figma;
}
export async function prepareRasterCodec(figma: FigmaAPI) {
  figma.rasterCodec ??= createCanvasKitRasterCodec(await initCanvasKit());
}
