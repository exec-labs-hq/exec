import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { projectDocFrom } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

it("returns actual per-client history and separates immediate native edits", async () => {
  const fixture = await hostFixture();
  const page = fixture.session.project.pages.get(0);
  for (const name of ["First", "Second"])
    await fixture.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "page_rename", id: page, name },
    });
  const first = (await fixture.call("undo.person", {
    clientId: "client-a",
  })) as { history: { revision: number; canUndo: boolean; canRedo: boolean } };
  expect(fixture.session.editor.graph.getNode(page)?.name).toBe("First");
  expect(first.history).toMatchObject({ canUndo: true, canRedo: true });
  const second = (await fixture.call("undo.person", {
    clientId: "client-a",
  })) as typeof first;
  expect(fixture.session.editor.graph.getNode(page)?.name).toBe("Page 1");
  expect(second.history).toMatchObject({ canUndo: false, canRedo: true });
  expect(second.history.revision).toBeGreaterThan(first.history.revision);
  expect(
    fixture.events
      .filter((event) => event.name === "history.changed")
      .every((event) => event.data.clientId === "client-a"),
  ).toBe(true);
});

it("preserves initial merge page metadata and refuses graph, native and tool edits", async () => {
  let file = "";
  const fixture = await hostFixture(async (dir) => {
    const manifest = JSON.parse(
      await readFile(join(dir, "canvas.json"), "utf8"),
    );
    file = manifest.pages[0].file;
    await writeFile(
      join(dir, file),
      "<<<<<<< ours\n{}\n=======\n{}\n>>>>>>> theirs\n",
    );
  });
  const pageId = fixture.session.project.pages.get(0);
  const opened = (await fixture.runtime.dispatch("project.open", {
    projectDir: fixture.projectDir,
    wiringDir: fixture.wiringDir,
    blobDir: fixture.blobDir,
    clientId: "client-a",
    actor: "person:test",
  })) as { conflict: unknown };
  expect(opened.conflict).toEqual({
    externalChangedFiles: [],
    mergeConflicts: [{ pageId, file }],
  });
  await expect(
    fixture.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "page_rename", id: pageId, name: "Lost" },
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  await expect(
    fixture.call("tool.call", {
      tool: "rename_node",
      args: { id: pageId, name: "Lost" },
      actor: "agent:mcp:test",
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  const copy = projectDocFrom(new Y.Doc());
  Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(fixture.session.project.doc));
  copy.nodes.get(pageId)!.set("name", "Lost");
  const update = Buffer.from(
    Y.encodeStateAsUpdate(
      copy.doc,
      Y.encodeStateVector(fixture.session.project.doc),
    ),
  ).toString("base64");
  copy.doc.destroy();
  await expect(
    fixture.call("sync.push", {
      clientId: "client-a",
      update,
      origin: { actor: "person:test", label: "Rename" },
    }),
  ).rejects.toMatchObject({ code: "conflict" });
  const result = await fixture.call("files.resolve", { choice: "keep_mine" });
  expect(result).toEqual({
    conflict: { externalChangedFiles: [], mergeConflicts: [] },
  });
  expect(await readFile(join(fixture.projectDir, file), "utf8")).not.toContain(
    "<<<<<<<",
  );
});

it("Load disk clears all actor history and emits the empty conflict state", async () => {
  const fixture = await hostFixture();
  await fixture.call("project.edit", {
    clientId: "client-a",
    edit: {
      kind: "page_rename",
      id: fixture.session.project.pages.get(0),
      name: "Unsaved",
    },
  });
  await fixture.call("files.resolve", { choice: "load_disk" });
  expect(fixture.session.personHistory.state("client-a")).toMatchObject({
    canUndo: false,
    canRedo: false,
  });
  expect(
    fixture.events.filter((event) => event.name === "project.conflict").at(-1)
      ?.data.conflict,
  ).toEqual({ externalChangedFiles: [], mergeConflicts: [] });
});
