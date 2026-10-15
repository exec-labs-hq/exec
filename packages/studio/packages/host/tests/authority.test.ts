import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { projectDocFrom } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";
function patch(
  fixture: Awaited<ReturnType<typeof hostFixture>>,
  change: (copy: ReturnType<typeof projectDocFrom>) => void,
) {
  const copy = projectDocFrom(new Y.Doc());
  Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(fixture.session.project.doc));
  change(copy);
  const update = Buffer.from(
    Y.encodeStateAsUpdate(
      copy.doc,
      Y.encodeStateVector(fixture.session.project.doc),
    ),
  ).toString("base64");
  copy.doc.destroy();
  return update;
}
describe("authoritative sync admission", () => {
  it("refuses protected sections and identity before touching document or undo", async () => {
    const fixture = await hostFixture();
    for (const change of [
      (copy: ReturnType<typeof projectDocFrom>) =>
        copy.meta.set("id", "cp_foreign"),
      (copy: ReturnType<typeof projectDocFrom>) =>
        copy.media.set("a".repeat(40), new Y.Map([["ext", "png"]])),
      (copy: ReturnType<typeof projectDocFrom>) =>
        copy.generations.set("gen_foreign", new Y.Map([["state", "done"]])),
      (copy: ReturnType<typeof projectDocFrom>) =>
        copy.doc.getMap("foreign").set("x", 1),
      (copy: ReturnType<typeof projectDocFrom>) =>
        copy.nodes.get(copy.pages.get(0))!.set("width", Number.NaN),
    ]) {
      const before = Y.encodeStateAsUpdate(fixture.session.project.doc);
      await expect(
        fixture.call("sync.push", {
          clientId: "client-a",
          origin: { actor: "person:test", label: "Edit" },
          update: patch(fixture, change),
        }),
      ).rejects.toMatchObject({ code: "invalid_arguments" });
      expect(Y.encodeStateAsUpdate(fixture.session.project.doc)).toEqual(
        before,
      );
      expect(
        fixture.session.history.forActor("person:test", {
          clientId: "client-a",
        }).undoStack,
      ).toHaveLength(0);
    }
  });
  it("binds person identity before the first project edit and isolates agents", async () => {
    const fixture = await hostFixture();
    await fixture.call("project.edit", {
      clientId: "client-a",
      edit: {
        kind: "page_rename",
        id: fixture.session.project.pages.get(0),
        name: "Renamed",
      },
    });
    await fixture.call("undo.person", { clientId: "client-a" });
    expect(fixture.session.editor.graph.getPages()[0].name).toBe("Page 1");
    await expect(
      fixture.call("sync.push", {
        clientId: "client-a",
        update: "AAA=",
        origin: { actor: "agent:run_other", label: "Impersonate" },
      }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
  });
  it("rejects unknown fields and non-curated tools", async () => {
    const fixture = await hostFixture();
    await expect(
      fixture.call("project.edit", {
        clientId: "client-a",
        extra: true,
        edit: { kind: "title", title: "Other" },
      }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
    await expect(
      fixture.call("tool.call", {
        actor: "agent:mcp:test",
        tool: "eval",
        args: { code: "process.exit()" },
      }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
  });
});
