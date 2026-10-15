// An icon-sized vector is never an image well: the guess that put a hero photo on a 14px glyph is refused,
// while a real image-well Rectangle and a large vector are still accepted.
import { expect, it } from "vitest";
import { createOrigin } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const make = (fx: Fx, type: "VECTOR" | "RECTANGLE", size: number) => {
  const { graph, state } = fx.session.editor;
  return fx.session.binding.transact(createOrigin({ actor: "system:test", label: "fixture" }), () =>
    graph.createNode(type, state.currentPageId, { x: 0, y: 0, width: size, height: size }),
  ).id;
};
const begin = (fx: Fx, id: string, target: string) =>
  fx.call("generation.begin", {
    generationId: id,
    actor: "person:test",
    clientId: "client-a",
    request: { prompt: "warm sunrise", target },
  });

it("refuses a 14px vector target with guidance", async () => {
  const fx = await hostFixture();
  await expect(begin(fx, "gen_g1", make(fx, "VECTOR", 14))).rejects.toThrow(/icon-sized/);
});

it("accepts a rectangle image well and a large vector, returning filled layer metadata", async () => {
  const fx = await hostFixture();
  const rectId = make(fx, "RECTANGLE", 14);
  await expect(begin(fx, "gen_g2", rectId)).resolves.toMatchObject({
    placeholders: [rectId],
    filled: [{ id: rectId, type: "RECTANGLE" }],
  });
  const vecId = make(fx, "VECTOR", 200);
  await expect(begin(fx, "gen_g3", vecId)).resolves.toMatchObject({
    placeholders: [vecId],
    filled: [{ id: vecId, type: "VECTOR" }],
  });
});
