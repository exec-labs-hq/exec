import * as Y from "yjs";
import { createDefaultNode, type NodeType } from "@exec-studio/scene-graph";
import { isPluginDataEntry } from "@exec-studio/scene-graph/plugin-data/field";
import { OPEN_PENCIL_PLUGIN_DATA } from "@exec-studio/scene-graph/plugin-data/fields";
import type { PluginDataEntry } from "@exec-studio/scene-graph/types";
import {
  createProjectGraph,
  projectDocFrom,
  type ProjectDoc,
} from "@exec-studio/sync";
import { canonicalJSON } from "@exec-studio/project";
import { HostError } from "./errors";
import { readOrderKey } from "@exec-studio/sync/tree/fields";
import { encodeNodeForYjs } from "@exec-studio/sync/codec";
import { validateRenderingField } from "./field-validation";
import { validateTimelineDocument } from "./ops/timeline-validate";
const TYPES = new Set([
  "CANVAS",
  "FRAME",
  "RECTANGLE",
  "ROUNDED_RECTANGLE",
  "ELLIPSE",
  "TEXT",
  "LINE",
  "STAR",
  "POLYGON",
  "VECTOR",
  "BOOLEAN_OPERATION",
  "GROUP",
  "SECTION",
  "COMPONENT",
  "COMPONENT_SET",
  "INSTANCE",
  "CONNECTOR",
  "SHAPE_WITH_TEXT",
]);
/** Session:counter ids, plus the namespaced form the copied Figma paste transfer allocates. */
const NODE_ID =
  /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):\d+$/;
/** The one optional field whose default is `undefined`: a boolean operation node names its operation. */
const BOOLEAN_OPERATIONS = new Set(["UNION", "SUBTRACT", "INTERSECT", "EXCLUDE"]);
const TREE_FIELDS = new Set(["parents", "page", "orderKey"]);
const sections = new Set([
  "meta",
  "pages",
  "nodes",
  "variables",
  "collections",
  "media",
  "generations",
  "settings",
  "timeline",
]);
function bad(): never {
  throw new HostError("invalid_arguments", "Canvas changes are invalid.");
}
function validateBindings(type: unknown, id: string, entries: PluginDataEntry[]) {
  const field = OPEN_PENCIL_PLUGIN_DATA.sketchBindings;
  let found = false;
  for (const entry of entries) {
    if (!isPluginDataEntry(entry, field)) continue;
    const anchors = field.decode(entry.value);
    if (found || type !== "LINE" || !anchors || (anchors.start !== null && anchors.start === anchors.end) ||
        [anchors.start, anchors.end].some(anchor => anchor !== null && (anchor === id || !NODE_ID.test(anchor))))
      bad();
    found = true;
  }
}
function bounded(value: unknown, depth = 0): void {
  if (depth > 32) bad();
  if (typeof value === "number" && !Number.isFinite(value)) bad();
  if (typeof value === "string" && value.length > 1024 * 1024) bad();
  if (value instanceof Uint8Array) {
    if (value.length > 1024 * 1024) bad();
    return;
  }
  if (value instanceof Y.AbstractType) {
    bounded(value.toJSON(), depth + 1);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 100000) bad();
    for (const item of value) bounded(item, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    )
      bad();
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) bad();
      bounded(item, depth + 1);
    }
  }
}
export function validateDocument(project: ProjectDoc) {
  if ([...project.doc.share.keys()].some((key) => !sections.has(key))) bad();
  const schema = project.meta.get("schema");
  if (
    (schema !== 1 && schema !== 3) || project.meta.has("presentation") ||
    (project.meta.has("clock") &&
      (!Number.isSafeInteger(project.meta.get("clock")) ||
        Number(project.meta.get("clock")) < 0)) ||
    typeof project.meta.get("id") !== "string" ||
    typeof project.meta.get("root") !== "string" ||
    typeof project.meta.get("title") !== "string" ||
    !String(project.meta.get("title")).length ||
    String(project.meta.get("title")).length > 256
  )
    bad();
  const pages = project.pages.toArray();
  if (
    !pages.length ||
    pages.length > 1000 ||
    new Set(pages).size !== pages.length ||
    project.nodes.size > 100000
  )
    bad();
  for (const [id, node] of project.nodes) {
    if (
      !(node instanceof Y.Map) ||
      !NODE_ID.test(id) ||
      node.get("id") !== id ||
      !TYPES.has(String(node.get("type")))
    )
      bad();
    const defaults = createDefaultNode(() => id, node.get("type") as NodeType);
    for (const [key, value] of node) {
      if (TREE_FIELDS.has(key)) continue;
      if (
        !Object.hasOwn(defaults, key) ||
        ["childIds", "parentId", "textPicture"].includes(key)
      )
        bad();
      const fallback = defaults[key as keyof typeof defaults];
      if (key === "booleanOperation" && BOOLEAN_OPERATIONS.has(value as string))
        continue;
      if (fallback !== null && typeof value !== typeof fallback) bad();
      if (Array.isArray(fallback) && !Array.isArray(value)) bad();
      bounded(value);
      validateRenderingField(key, value);
      if (key === "pluginData") validateBindings(node.get("type"), id, value as PluginDataEntry[]);
    }
    if (
      typeof node.get("name") !== "string" ||
      ["x", "y", "width", "height", "rotation", "opacity"].some(
        (key) => typeof node.get(key) !== "number",
      )
    )
      bad();
    if (
      Number(node.get("width")) < 0 ||
      Number(node.get("height")) < 0 ||
      Number(node.get("opacity")) < 0 ||
      Number(node.get("opacity")) > 1
    )
      bad();
    const parents = node.get("parents");
    if (!(parents instanceof Y.Map) || parents.size > 10000) bad();
    for (const [parent, counter] of parents)
      if (
        !NODE_ID.test(parent) ||
        !Number.isSafeInteger(counter) ||
        Number(counter) < 0
      )
        bad();
    if (
      id !== project.meta.get("root") &&
      (!readOrderKey(node) ||
        (node.get("type") === "CANVAS"
          ? node.get("page") != null && node.get("page") !== id
          : typeof node.get("page") !== "string"))
    )
      bad();
  }
  for (const table of [
    project.meta,
    project.variables,
    project.collections,
    project.settings,
    project.media,
    project.generations,
  ])
    bounded(table);
  validateTimelineDocument(project);
  const graph = createProjectGraph(project);
  const root = graph.getNode(graph.rootId);
  const defaultRoot = createDefaultNode(() => graph.rootId, "FRAME", {
    name: "Document",
    width: 0,
    height: 0,
  });
  if (
    !root ||
    canonicalJSON(encodeNodeForYjs(root)) !==
      canonicalJSON(encodeNodeForYjs(defaultRoot))
  )
    bad();
  if (
    !graph.getNode(graph.rootId) ||
    graph.getPages().length !== pages.length ||
    pages.some((id) => graph.getNode(id)?.type !== "CANVAS")
  )
    bad();
  for (const node of graph.nodes.values()) {
    if (node.id === graph.rootId) continue;
    if (
      node.type === "CANVAS" &&
      (node.parentId !== graph.rootId || !pages.includes(node.id))
    )
      bad();
    const visited = new Set<string>();
    let current = node;
    let pageId: string | undefined;
    while (current.parentId) {
      if (current.type === "CANVAS") pageId ??= current.id;
      if (visited.has(current.id) || visited.size > 256) bad();
      visited.add(current.id);
      const parent = graph.getNode(current.parentId);
      if (!parent) bad();
      current = parent;
    }
    if (current.id !== graph.rootId) bad();
    if (
      node.type !== "CANVAS" &&
      (!pageId || project.nodes.get(node.id)?.get("page") !== pageId)
    )
      bad();
  }
  return graph;
}
export function candidateUpdate(
  project: ProjectDoc,
  bytes: Uint8Array,
  person = false,
): ProjectDoc {
  const candidate = projectDocFrom(new Y.Doc());
  try {
    Y.applyUpdate(candidate.doc, Y.encodeStateAsUpdate(project.doc));
    Y.applyUpdate(candidate.doc, bytes);
    if (person) {
      for (const key of ["id", "schema", "presentation", "createdAt", "root", "treeFormat"])
        if (candidate.meta.get(key) !== project.meta.get(key)) bad();
      if (
        canonicalJSON(candidate.media.toJSON()) !==
          canonicalJSON(project.media.toJSON()) ||
        canonicalJSON(candidate.generations.toJSON()) !==
          canonicalJSON(project.generations.toJSON())
      )
        bad();
    }
    validateDocument(candidate);
    return candidate;
  } catch (error) {
    candidate.doc.destroy();
    if (error instanceof HostError) throw error;
    bad();
  }
}
