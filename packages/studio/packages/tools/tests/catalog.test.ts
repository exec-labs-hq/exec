import { describe, expect, it } from "vitest";
import { ALL_TOOLS } from "@exec-studio/core/tools";
import { CATEGORIES, TOOL_CATEGORIES } from "../src/catalog";
import { CanvasInputError } from "../src/invalid-input";
import { getCuratedTool } from "../src/table";
import { motionTools } from "../src/motion-tools";
import { timelineTools } from "../src/timeline-tools";

/** The allow-list before categories existed: none of these may disappear. */
const ORIGINAL = `get_page_tree node_tree get_node describe get_jsx export_image render batch_update update_node
  set_layout set_layout_child set_text set_text_properties set_font set_fill set_stroke set_effects set_radius
  set_opacity group_nodes ungroup_node reparent_node clone_node delete_node rename_node node_move node_resize
  query_nodes find_nodes list_variables list_collections create_collection create_variable set_variable
  bind_variable unbind_variable list_pages create_page insert_icon search_icons`.split(/\s+/);
const run = (name: string, args: Record<string, unknown>) =>
  getCuratedTool(name).execute(undefined as never, args) as Record<string, any>;

describe("canvas tool catalog", () => {
  it("keeps every tool that was already allowed", () => {
    for (const name of ORIGINAL) {
      expect(TOOL_CATEGORIES.has(name), name).toBe(true);
      expect(getCuratedTool(name).name).toBe(name);
    }
  });

  it("lists only real tools that cannot reach the network, run code or move the viewport", () => {
    const real = new Map([...ALL_TOOLS, ...timelineTools, ...motionTools].map((tool) => [tool.name, tool]));
    for (const name of TOOL_CATEGORIES.keys()) {
      const tool = real.get(name);
      expect(tool, name).toBeDefined();
      expect(tool!.availability, name).toBe("default");
      expect(tool!.capabilities, name).not.toContain("code:execute");
      expect(tool!.execution.mutation, name).not.toBe("view");
      if (name !== "insert_icon" && name !== "search_icons")
        expect(tool!.capabilities, name).not.toContain("network:access");
    }
  });

  it("refuses anything that is not listed", () => {
    for (const name of ["eval", "stock_photo", "import_svg", "export_pdf", "select_nodes", "nope"])
      expect(() => getCuratedTool(name), name).toThrow("Unknown canvas tool");
  });

  it("shows every category with a count, then the tools of one with one-line summaries", () => {
    const { categories } = run("tool_catalog", {});
    expect(categories.map((entry: { category: string }) => entry.category)).toEqual(Object.keys(CATEGORIES));
    for (const entry of categories) expect(entry.count).toBeGreaterThan(0);
    const { tools } = run("tool_catalog", { category: "Shapes" });
    expect(tools.map((tool: { name: string }) => tool.name)).toContain("boolean_subtract");
    for (const tool of tools) {
      expect(tool.summary.length).toBeGreaterThan(0);
      expect(tool.summary.length).toBeLessThanOrEqual(110);
      expect(tool.mutates).toBe(getCuratedTool(tool.name).mutates);
    }
  });

  it("rejects an unknown category", () => {
    expect(() => getCuratedTool("tool_catalog").execute(undefined as never, { category: "Nope" })).toThrow();
  });

  it("shows one tool's exact arguments and which door runs it", () => {
    const write = run("tool_schema", { name: "boolean_union" });
    expect(write).toMatchObject({ name: "boolean_union", category: "Shapes", mutates: true, door: "canvas_apply" });
    expect(write.input.type).toBe("object");
    expect(write.input.properties).toBeTypeOf("object");
    expect(run("tool_schema", { name: "node_children" })).toMatchObject({ mutates: false, door: "canvas_call" });
  });

  it("describes only listed tools", () => {
    for (const name of ["eval", "tool_catalog", "update_canvas_nodes", "nope"])
      expect(() => getCuratedTool("tool_schema").execute(undefined as never, { name }), name).toThrow();
    expect(() => getCuratedTool("tool_schema").execute(undefined as never, { name: "Not A Name" })).toThrow();
  });

  it("classifies an unlisted name as an unknown tool, not a generic error", () => {
    // `canvas_open` is a built-in tool, answered natively; the host has no internal tool by that name.
    for (const name of ["canvas_open", "render_jsx", "nope"]) {
      const thrown = (() => {
        try {
          getCuratedTool("tool_schema").execute(undefined as never, { name });
        } catch (error) {
          return error;
        }
      })();
      expect(thrown, name).toBeInstanceOf(CanvasInputError);
      expect(thrown, name).toMatchObject({ reason: "unknown_tool" });
      expect((thrown as CanvasInputError).field, name).toBeUndefined();
    }
  });
});
