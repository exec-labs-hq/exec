// Regression: an image generated into an existing image well must be visible in the rendered
// canvas. Fills paint in array order (index 0 first), so the image has to sit above the well's
// own paints. Goes through the same host path as canvas_screenshot.
import { expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { initCanvasKit } from "@exec-studio/core/io";
import { computeImageHash } from "@exec-studio/scene-graph";
import { createOrigin } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

const RED = [255, 0, 0, 255];
const WELL = { r: 0.208, g: 0.267, b: 0.22, a: 1 }; // #354438, the agent's opaque well colour

async function redPng(): Promise<Uint8Array> {
  const ck = await initCanvasKit();
  const surface = ck.MakeSurface(8, 8)!;
  try {
    surface.getCanvas().clear(ck.Color(255, 0, 0, 1));
    const image = surface.makeImageSnapshot();
    try {
      return image.encodeToBytes()!;
    } finally {
      image.delete();
    }
  } finally {
    surface.delete();
  }
}

async function centrePixel(base64: string): Promise<number[]> {
  const ck = await initCanvasKit();
  const image = ck.MakeImageFromEncoded(Buffer.from(base64, "base64"))!;
  try {
    const [width, height] = [image.width(), image.height()];
    const pixels = image.readPixels(0, 0, {
      width,
      height,
      alphaType: ck.AlphaType.Unpremul,
      colorType: ck.ColorType.RGBA_8888,
      colorSpace: ck.ColorSpace.SRGB,
    })!;
    const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    return Array.from(pixels.slice(offset, offset + 4));
  } finally {
    image.delete();
  }
}

it("shows a generated image above the opaque fill of the Rect it targets", async () => {
  const fx = await hostFixture();
  const bytes = await redPng();
  const hash = computeImageHash(bytes);
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, "media", hash.slice(0, 2), `${hash}.png`), bytes);
  await fx.call("media.register", {
    hash, ext: "png", mime: "image/png", bytes: bytes.length, width: 8, height: 8, source: "generated",
  });
  const { graph, state } = fx.session.editor;
  const well = fx.session.binding.transact(
    createOrigin({ actor: "system:test", label: "fixture" }),
    () =>
      graph.createNode("RECTANGLE", state.currentPageId, {
        name: "Kyoto Hero Photo",
        width: 64,
        height: 64,
        fills: [{ type: "SOLID", color: WELL, opacity: 1, visible: true }],
      }),
  ).id;

  await fx.call("generation.begin", {
    generationId: "gen_visible",
    actor: "agent:test",
    request: { prompt: "kyoto lane", target: well },
  });
  await fx.call("generation.complete", {
    generationId: "gen_visible",
    outputs: [{ hash, ext: "png", width: 8, height: 8 }],
  });

  const shot = (await fx.call("screenshot", { nodeId: well, maxSide: 64 })) as { png: string };
  expect(await centrePixel(shot.png)).toEqual(RED);
});
