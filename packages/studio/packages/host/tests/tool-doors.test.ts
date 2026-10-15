import { expect, it } from "vitest";
import * as Y from "yjs";
import { hostFixture } from "./fixtures";

const actor = "agent:mcp:test";

async function twoShapes() {
  const fixture = await hostFixture();
  const rendered = (await fixture.call("tool.call", {
    actor,
    tool: "render",
    args: {
      jsx: '<Frame name="Board" width={200} height={200}><Rectangle name="A" x={0} y={0} width={80} height={80} background="#ff0000" /><Rectangle name="B" x={40} y={40} width={80} height={80} background="#0000ff" /></Frame>',
    },
  })) as { id: string };
  const children = (await fixture.call("tool.call", {
    actor,
    tool: "node_children",
    args: { id: rendered.id },
  })) as { children?: Array<{ id: string }> } | Array<{ id: string }>;
  const list = Array.isArray(children) ? children : (children.children ?? []);
  return { fixture, frame: rendered.id, ids: list.map((child) => child.id) };
}

it("discovers tools, then runs a listed read tool and a listed write tool through their own doors", async () => {
  const { fixture, frame, ids } = await twoShapes();
  expect(ids).toHaveLength(2);
  const catalog = (await fixture.call("tool.call", { actor, tool: "tool_catalog", args: {}, expect: "read" })) as {
    categories: Array<{ category: string }>;
  };
  expect(catalog.categories.map((entry) => entry.category)).toContain("Shapes");
  const schema = (await fixture.call("tool.call", {
    actor,
    tool: "tool_schema",
    args: { name: "boolean_union" },
    expect: "read",
  })) as { door: string };
  expect(schema.door).toBe("canvas_apply");
  const discovered = (await fixture.runtime.dispatch("tool.discover", {
    tool: "tool_schema",
    args: { name: "boolean_union" },
  })) as { door: string };
  expect(discovered.door).toBe("canvas_apply");
  const before = Y.encodeStateAsUpdate(fixture.session.project.doc);
  await fixture.call("tool.call", { actor, tool: "boolean_union", args: { ids }, expect: "write" });
  expect(Y.encodeStateAsUpdate(fixture.session.project.doc)).not.toEqual(before);
  const after = (await fixture.call("tool.call", {
    actor,
    tool: "node_children",
    args: { id: frame },
    expect: "read",
  })) as { children?: unknown[] } | unknown[];
  expect(Array.isArray(after) ? after : after.children).toHaveLength(1);
});

it("refuses a tool that writes through the read-only door, and changes nothing", async () => {
  const { fixture, ids } = await twoShapes();
  const before = Y.encodeStateAsUpdate(fixture.session.project.doc);
  await expect(
    fixture.call("tool.call", { actor, tool: "set_locked", args: { id: ids[0], value: true }, expect: "read" }),
  ).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("canvas_apply") });
  expect(Y.encodeStateAsUpdate(fixture.session.project.doc)).toEqual(before);
});

it("refuses a tool that only reads through the write door", async () => {
  const { fixture, ids } = await twoShapes();
  await expect(
    fixture.call("tool.call", { actor, tool: "node_children", args: { id: ids[0] }, expect: "write" }),
  ).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("canvas_call") });
});

it("tells the agent where to look when a door call has the wrong arguments", async () => {
  const { fixture, ids } = await twoShapes();
  await expect(
    fixture.call("tool.call", { actor, tool: "set_locked", args: { id: ids[0], locked: "yes" }, expect: "write" }),
  ).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("canvas_tool_schema") });
});

it("refuses a tool that is not listed, through either door", async () => {
  const { fixture } = await twoShapes();
  for (const expect_ of ["read", "write"] as const)
    await expect(
      fixture.call("tool.call", { actor, tool: "eval", args: { code: "1" }, expect: expect_ }),
    ).rejects.toMatchObject({ code: "invalid_arguments" });
});

it("leaves the existing hot-tool path, which sends no door, unchanged", async () => {
  const { fixture, ids } = await twoShapes();
  await fixture.call("tool.call", { actor, tool: "set_locked", args: { id: ids[0], value: true } });
  expect(fixture.session.editor.graph.getNode(ids[0]!)?.locked).toBe(true);
});

it.each([
  ["set_blend", (i: string[]) => ({ id: i[0], mode: "MULTIPLY" }), "write"],
  ["set_rotation", (i: string[]) => ({ id: i[0], angle: 15 }), "write"],
  ["set_visible", (i: string[]) => ({ id: i[0], value: false }), "write"],
  ["arrange", (i: string[]) => ({ ids: i, mode: "row" }), "write"],
  ["flatten_nodes", (i: string[]) => ({ ids: i }), "write"],
  ["create_component", (i: string[]) => ({ id: i[0] }), "write"],
  ["node_bounds", (i: string[]) => ({ id: i[0] }), "read"],
  ["lint", () => ({}), "read"],
  ["analyze_colors", () => ({}), "read"],
] as const)("%s runs through its door on a real canvas", async (tool, args, door) => {
  const { fixture, ids } = await twoShapes();
  await expect(fixture.call("tool.call", { actor, tool, args: args(ids), expect: door })).resolves.toBeDefined();
});
