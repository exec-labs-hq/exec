import { afterEach, expect, test } from "vitest";
import * as Y from "yjs";
import { createEditor } from "@exec-studio/core/editor";
import {
  bindProjectGraph,
  createOrigin,
  createProjectGraph,
  projectDocFrom,
} from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
type Result = {
  id?: string;
  update: string;
  history: { revision: number; canUndo: boolean; canRedo: boolean };
};
function replica(bytes?: Uint8Array) {
  const project = projectDocFrom(new Y.Doc());
  if (bytes) Y.applyUpdate(project.doc, bytes);
  const editor = createEditor({
    graph: createProjectGraph(project),
    skipInitialGraphSetup: true,
  });
  const origin = createOrigin({
    actor: "person:test",
    clientId: "client-a",
    label: "Edit",
  });
  const binding = bindProjectGraph(project, editor, () => origin);
  editor.subscribeToGraph();
  cleanups.push(() => {
    binding.destroy();
    editor.dispose();
    project.doc.destroy();
  });
  return { project, editor, binding };
}
const vector = (doc: Y.Doc) =>
  Buffer.from(Y.encodeStateVector(doc)).toString("base64");
const apply = (doc: Y.Doc, result: Result) => {
  expect(typeof result.update).toBe("string");
  Y.applyUpdate(doc, Buffer.from(result.update, "base64"));
};

test.each(["title", "page_rename", "image_settings", "page_create"])(
  "native %s reply converges without its own-client events",
  async (kind) => {
    const host = await hostFixture();
    const ui = replica(Y.encodeStateAsUpdate(host.session.project.doc));
    const page = host.session.project.pages.get(0)!;
    const edits: Record<string, Record<string, unknown>> = {
      title: { kind: "title", title: "Native title" },
      page_rename: { kind: "page_rename", id: page, name: "Native page" },
      image_settings: {
        kind: "image_settings",
        model: "image-model",
        params: { resolution: "1024x1024" },
      },
      page_create: { kind: "page_create", name: "Second" },
    };
    // Omission remains compatible and still returns authoritative bytes.
    const result = (await host.call("project.edit", {
      clientId: "client-a",
      edit: edits[kind],
    })) as Result;
    const own = host.events
      .filter((event) => event.name === "sync.update")
      .at(-1)!;
    expect(own.data.clientId).toBeUndefined();
    expect(own.data.origin).toMatchObject({ clientId: "client-a" });
    apply(ui.project.doc, result);
    expect(result.history).toEqual(
      host.session.personHistory.state("client-a"),
    );
    expect(ui.project.meta.toJSON()).toEqual(
      host.session.project.meta.toJSON(),
    );
    expect(ui.project.settings.toJSON()).toEqual(
      host.session.project.settings.toJSON(),
    );
    expect(ui.editor.graph.getPages().map((p) => [p.id, p.name])).toEqual(
      host.session.editor.graph.getPages().map((p) => [p.id, p.name]),
    );
    if (kind === "page_create")
      expect(result.id).toBe(ui.editor.graph.getPages()[1].id);
  },
);

test("an active person undo reply converges without waiting for a sync event", async () => {
  const host = await hostFixture();
  const page = host.session.project.pages.get(0)!;
  await host.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "page_rename", id: page, name: "Recorded" },
  });
  const ui = replica(Y.encodeStateAsUpdate(host.session.project.doc));
  const result = (await host.call("undo.person", {
    clientId: "client-a",
  })) as Result;
  apply(ui.project.doc, result);
  expect(ui.editor.graph.getNode(page)!.name).toBe("Page 1");
  expect(result.history).toMatchObject({ canUndo: false, canRedo: true });
});

test("reply against the UI vector includes an earlier remote clock prefix", async () => {
  const host = await hostFixture();
  const page = host.session.project.pages.get(0)!;
  let node = "";
  host.session.binding.transact(
    createOrigin({ actor: "agent:mcp:fixture", label: "Fixture" }),
    () => {
      node = host.session.editor.graph.createNode("RECTANGLE", page, {
        y: 10,
      }).id;
    },
  );
  const ui = replica(Y.encodeStateAsUpdate(host.session.project.doc));
  const clientVector = vector(ui.project.doc);
  host.session.binding.transact(
    createOrigin({ actor: "agent:mcp:remote", label: "Remote" }),
    () => {
      host.session.editor.graph.updateNode(node, { y: 70 });
    },
  );
  const result = (await host.call("project.edit", {
    clientId: "client-a",
    stateVector: clientVector,
    edit: { kind: "title", title: "Native title" },
  })) as Result;
  apply(ui.project.doc, result);
  expect(ui.project.meta.get("title")).toBe("Native title");
  expect(ui.editor.graph.getNode(node)!.y).toBe(70);
  expect(Y.decodeStateVector(Y.encodeStateVector(ui.project.doc))).toEqual(
    Y.decodeStateVector(Y.encodeStateVector(host.session.project.doc)),
  );
});

test.each(["result-first", "event-first"])(
  "native history converges with %s replay",
  async (order) => {
    const host = await hostFixture();
    const page = host.session.project.pages.get(0)!;
    await host.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "page_rename", id: page, name: "Recorded" },
    });
    const ui = replica(Y.encodeStateAsUpdate(host.session.project.doc));
    for (const op of ["undo.person", "redo.person"]) {
      const start = host.events.length;
      const result = (await host.call(op, {
        clientId: "client-a",
        stateVector: vector(ui.project.doc),
      })) as Result;
      const emitted = host.events
        .slice(start)
        .filter((event) => event.name === "sync.update");
      const applyEvents = () => {
        for (const event of emitted)
          Y.applyUpdate(
            ui.project.doc,
            Buffer.from(event.data.update as string, "base64"),
          );
      };
      if (order === "event-first") applyEvents();
      apply(ui.project.doc, result);
      expect(ui.editor.graph.getNode(page)!.name).toBe(
        op === "undo.person" ? "Page 1" : "Recorded",
      );
      const history = host.session.personHistory.state("client-a");
      expect(result.history).toEqual(history);
      applyEvents();
      apply(ui.project.doc, result);
      expect(host.session.personHistory.state("client-a")).toEqual(history);
      expect(ui.editor.undo.canUndo).toBe(false);
    }
  },
);

test.each(["project.edit", "undo.person", "redo.person"])(
  "%s refuses malformed Yjs vectors before document or history mutation",
  async (op) => {
    const host = await hostFixture();
    await host.call("project.edit", {
      clientId: "client-a",
      edit: { kind: "title", title: "Recorded" },
    });
    if (op === "redo.person")
      await host.call("undo.person", { clientId: "client-a" });
    const before = Y.encodeStateAsUpdate(host.session.project.doc);
    const history = host.session.personHistory.state("client-a");
    const count = host.events.length;
    await expect(
      host.call(op, {
        clientId: "client-a",
        stateVector: Buffer.from([1]).toString("base64"),
        ...(op === "project.edit"
          ? { edit: { kind: "title", title: "Lost" } }
          : {}),
      }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(Y.encodeStateAsUpdate(host.session.project.doc)).toEqual(before);
    expect(host.session.personHistory.state("client-a")).toEqual(history);
    expect(host.events).toHaveLength(count);
  },
);

test("omitted vector returns a full snapshot even when undo has no available step", async () => {
  const host = await hostFixture();
  // Decode into a fresh Doc without constructing a graph that seeds a page.
  const project = projectDocFrom(new Y.Doc());
  cleanups.push(() => project.doc.destroy());
  const result = (await host.call("undo.person", {
    clientId: "client-a",
  })) as Result;
  apply(project.doc, result);
  expect(project.pages.toArray()).toEqual(host.session.project.pages.toArray());
  expect(project.meta.get("title")).toBe("Canvas");
  expect(result.history).toEqual(host.session.personHistory.state("client-a"));
});
