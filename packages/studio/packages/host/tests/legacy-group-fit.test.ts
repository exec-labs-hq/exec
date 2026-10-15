// A group saved around a larger layer (generated before groups were fitted at creation) is as large as
// what it holds the next time the canvas opens, so its selection box matches its image.
import { expect, it } from "vitest";
import { createOrigin } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const reopen = async (fx: Fx) => {
  await fx.call("project.close", { clientId: "client-a" });
  await fx.call("project.unload");
  await fx.runtime.dispatch("project.open", {
    projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "client-b", actor: "person:test",
  });
  return fx.runtime.projects.get(fx.projectId).editor.graph;
};

it("opens a group saved at its default size as large as the image it holds", async () => {
  const fx = await hostFixture();
  const { graph, state } = fx.session.editor;
  const ids = fx.session.binding.transact(createOrigin({ actor: "system:test", label: "legacy" }), () => {
    const group = graph.createNode("GROUP", state.currentPageId, { name: "Legacy", x: 140, y: 60, width: 89, height: 101 });
    const image = graph.createNode("RECTANGLE", group.id, { name: "Image", x: 0, y: 0, width: 320, height: 180 });
    const empty = graph.createNode("GROUP", state.currentPageId, { name: "Empty", x: 0, y: 0, width: 100, height: 100 });
    return { group: group.id, image: image.id, empty: empty.id };
  });
  const healed = await reopen(fx);
  expect(healed.getNode(ids.group)).toMatchObject({ x: 140, y: 60, width: 320, height: 180 });
  expect(healed.getNode(ids.image)).toMatchObject({ x: 0, y: 0, width: 320, height: 180 });
  // Nothing is deleted on open: a group with no layers is left exactly as it was.
  expect(healed.getNode(ids.empty)).toMatchObject({ width: 100, height: 100 });
});
