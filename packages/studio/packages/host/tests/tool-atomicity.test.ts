import { expect, it } from "vitest";
import * as Y from "yjs";
import { hostFixture } from "./fixtures";

it("does not commit partial upstream batch results when any operation fails", async () => {
  const fixture = await hostFixture();
  const page = fixture.session.project.pages.get(0);
  const before = Y.encodeStateAsUpdate(fixture.session.project.doc);
  await expect(
    fixture.call("tool.call", {
      actor: "agent:mcp:test",
      tool: "batch_update",
      args: {
        operations: JSON.stringify([
          { id: page, props: { name: "Partial" } },
          { id: "999:999", props: { name: "Missing" } },
        ]),
      },
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(Y.encodeStateAsUpdate(fixture.session.project.doc)).toEqual(before);
  expect(fixture.session.editor.graph.getNode(page)?.name).toBe("Page 1");
  expect(
    fixture.session.history.forActor("agent:mcp:test").undoStack,
  ).toHaveLength(0);
});

it("refuses malformed nested rendering fields before authoritative sync", async () => {
  const fixture = await hostFixture();
  const { projectDocFrom } = await import("@exec-studio/sync");
  for (const [field, value] of [
    ["fills", [null]],
    ["effects", [1]],
    ["vectorNetwork", { vertices: null, segments: [], regions: [] }],
  ] as const) {
    const copy = projectDocFrom(new Y.Doc());
    Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(fixture.session.project.doc));
    copy.nodes.get(copy.pages.get(0))!.set(field, value);
    const update = Buffer.from(
      Y.encodeStateAsUpdate(
        copy.doc,
        Y.encodeStateVector(fixture.session.project.doc),
      ),
    ).toString("base64");
    copy.doc.destroy();
    const before = Y.encodeStateAsUpdate(fixture.session.project.doc);
    await expect(
      fixture.call("sync.push", {
        clientId: "client-a",
        update,
        origin: { actor: "person:test", label: "Invalid appearance" },
      }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(Y.encodeStateAsUpdate(fixture.session.project.doc)).toEqual(before);
  }
});
