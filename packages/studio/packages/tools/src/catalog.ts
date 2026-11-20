/**
 * The canvas tools an agent may reach, grouped for discovery.
 *
 * This is the one allow-list: a tool is callable through the host only when it is named here, and the
 * category is what `tool_catalog` shows the agent first. Adding a tool is a reviewed, tested change.
 * Tools that reach the network or filesystem, run code, or only move the viewport are never listed.
 */
export const CATEGORIES = {
  Read: "Inspect the page: nodes, trees, bounds, JSX.",
  Create: "Create nodes from JSX, shapes, pages and icons.",
  Style: "Fills, strokes, effects, opacity, fonts and text properties.",
  Layout: "Auto layout, sizing, moving and arranging nodes.",
  Structure: "Group, clone, reparent, rename, delete and batch updates.",
  Shapes: "Boolean operations and flattening shapes.",
  Components: "Turn nodes into components and create instances.",
  Variables: "Design variables and collections, and binding them.",
  Export: "Render a node as an image.",
  Analyze: "Lint and measure colors, typography, spacing and overlaps.",
  timeline: "Inspect and check the project timeline.",
  motion: "Adjust motion graphic parameters and definitions.",
} as const;

export type ToolCategory = keyof typeof CATEGORIES;

const names = (category: ToolCategory, list: string): Array<[string, ToolCategory]> =>
  list.split(/\s+/).filter(Boolean).map((name) => [name, category]);

export const TOOL_CATEGORIES: ReadonlyMap<string, ToolCategory> = new Map([
  ...names("Read", `get_page_tree node_tree get_node describe get_jsx query_nodes find_nodes list_pages
    node_bounds node_ancestors node_children node_bindings get_current_page page_bounds`),
  ...names("Create", "render create_shape create_page insert_icon search_icons"),
  ...names("Style", `set_fill set_stroke set_effects set_radius set_opacity set_font set_text set_text_properties
    set_visible set_blend set_locked set_stroke_align set_rotation set_constraints set_minmax set_font_range
    set_text_resize`),
  ...names("Layout", "set_layout set_layout_child node_resize node_move arrange"),
  ...names("Structure", "update_node batch_update group_nodes ungroup_node reparent_node clone_node delete_node rename_node"),
  ...names("Shapes", "boolean_union boolean_subtract boolean_intersect boolean_exclude flatten_nodes"),
  ...names("Components", "create_component create_instance node_to_component"),
  ...names("Variables", `list_variables list_collections get_variable find_variables get_collection
    create_collection create_variable set_variable bind_variable unbind_variable delete_variable delete_collection`),
  ...names("Export", "export_image"),
  ...names("Analyze", `lint lint_fix analyze_colors analyze_typography analyze_spacing analyze_clusters
    analyze_overlaps design_to_tokens design_to_component_map`),
  ...names("timeline", "timeline_verify"),
  ...names("motion", "motion_params"),
]);
