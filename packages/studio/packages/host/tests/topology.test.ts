import { expect, it } from "vitest";
import * as Y from "yjs";
import { createEditor } from "@exec-studio/core/editor/create";
import {
  bindProjectGraph,
  createProjectDoc,
  createProjectGraph,
  createOrigin,
  projectDocFrom,
} from "@exec-studio/sync";
import { validateDocument } from "../src/document-validation";
import { hostFixture } from "./fixtures";

it("admits a real engine/binding seed with nullable page metadata on its CANVAS", () => {
  const project = createProjectDoc({ id: "cp_seed", title: "Canvas" });
  const editor = createEditor({ graph: createProjectGraph(project) });
  const binding = bindProjectGraph(project, editor, () =>
    createOrigin({ actor: "system:seed", label: "Seed" }),
  );
  try {
    expect(
      project.nodes.get(project.pages.get(0))!.get("page"),
    ).toBeUndefined();
    expect(() => validateDocument(project)).not.toThrow();
  } finally {
    binding.destroy();
    editor.dispose();
    project.doc.destroy();
  }
});

it("refuses ordinary nodes outside a page, mismatched page metadata and nested CANVAS nodes", async () => {
  const fixture = await hostFixture();
  const graph = fixture.session.editor.graph;
  const first = graph.getPages()[0].id;
  const second = graph.addPage("Second").id;
  const node = graph.createNode("RECTANGLE", first);
  fixture.session.binding.flush();
  fixture.session.project.nodes.get(second)!.set("page", second);
  expect(() => validateDocument(fixture.session.project)).not.toThrow();
  for (const modify of [
    (copy: ReturnType<typeof projectDocFrom>) => {
      copy.nodes
        .get(node.id)!
        .set("parents", new Y.Map([[graph.rootId, 10000]]));
    },
    (copy: ReturnType<typeof projectDocFrom>) => {
      copy.nodes.get(node.id)!.set("page", second);
    },
    (copy: ReturnType<typeof projectDocFrom>) => {
      copy.nodes.get(first)!.set("parents", new Y.Map([[second, 10000]]));
    },
  ]) {
    const copy = projectDocFrom(new Y.Doc());
    Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(fixture.session.project.doc));
    modify(copy);
    try {
      expect(() => validateDocument(copy)).toThrow();
    } finally {
      copy.doc.destroy();
    }
  }
});

it("refuses root fields that the contracted file format cannot persist", async () => {
  const fixture = await hostFixture();
  const root = fixture.session.project.nodes.get(
    String(fixture.session.project.meta.get("root")),
  )!;
  root.set("width", 400);
  expect(() => validateDocument(fixture.session.project)).toThrow();
});

it("requires an exact nonnegative move clock", async () => {
  const fixture = await hostFixture();
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    fixture.session.project.meta.set("clock", value);
    expect(() => validateDocument(fixture.session.project)).toThrow();
  }
});
