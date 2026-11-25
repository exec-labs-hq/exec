import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { createEditor } from "@exec-studio/core/editor/create";
import { writeProject, slugFromTitle } from "@exec-studio/project";
import { parseManifest } from "../../../project/src/schema";
import { MANIFEST_FILE, readText } from "@exec-studio/project/files";
import {
  createProjectDoc,
  createProjectGraph,
  bindProjectGraph,
  createOrigin,
  transact,
} from "@exec-studio/sync";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";
import { assertPageEditable } from "../admission";
import { readStateVector, encodeStateUpdate } from "../state-vector";
export async function createProject(
  dir: string,
  title: string,
  imageModel?: string,
) {
  const project = createProjectDoc({
    id: `cp_${randomUUID()}`,
    title,
    ...(imageModel ? { imageModel } : {}),
  });
  const editor = createEditor({ graph: createProjectGraph(project) });
  const binding = bindProjectGraph(project, editor, () =>
    createOrigin({ actor: "system:create", label: "Create canvas" }),
  );
  try {
    const first = editor.graph.getPages()[0];
    editor.graph.updateNode(first.id, { name: "Page 1" });
    binding.flush();
    if (await readText(dir, MANIFEST_FILE, 8 * 1024 * 1024, true))
      throw new HostError(
        "conflict",
        "A canvas already exists in this folder.",
      );
    await writeProject(dir, project);
    return {
      projectId: project.meta.get("id"),
      slug: basename(dir) || slugFromTitle(title),
    };
  } finally {
    binding.destroy();
    editor.dispose();
    project.doc.destroy();
  }
}
export async function listProjects(dirs: string[]) {
  const projects = [];
  for (const dir of dirs) {
    try {
      const manifest = parseManifest(
        (await readText(dir, MANIFEST_FILE, 8 * 1024 * 1024))!,
      );
      projects.push({
        projectId: manifest.id,
        dir,
        title: manifest.title,
        pages: manifest.pages,
        updatedAt: manifest.createdAt,
      });
    } catch {
      projects.push({ dir, title: basename(dir), pages: [], updatedAt: null });
    }
  }
  return { projects };
}
export function editProject(
  session: ProjectSession,
  clientId: string,
  edit: Record<string, unknown>,
  stateVector?: string,
) {
  const vector = readStateVector(stateVector);
  const origin = session.person(clientId);
  const graph = session.editor.graph;
  const pageId = edit.id as string;
  if (
    ["page_rename", "page_delete"].includes(String(edit.kind)) &&
    graph.getNode(pageId)?.type !== "CANVAS"
  )
    throw new HostError("not_found", "Canvas page does not exist.");
  if (edit.kind === "page_delete" && graph.getPages().length === 1)
    throw new HostError(
      "invalid_arguments",
      "A canvas needs at least one page.",
    );
  if (edit.kind === "page_order") {
    const ids = edit.ids as string[];
    if (
      new Set(ids).size !== ids.length ||
      ids.length !== session.project.pages.length ||
      ids.some((id) => !session.project.pages.toArray().includes(id))
    )
      throw new HostError("invalid_arguments", "Canvas page order is invalid.");
  }
  let created: string | undefined;
  if (["page_rename", "page_delete"].includes(String(edit.kind)))
    assertPageEditable(session, pageId);
  if (edit.kind === "page_order")
    for (const id of session.project.pages.toArray())
      assertPageEditable(session, id);
  session.personHistory.boundary(clientId, () =>
    session.binding.transact(origin, () => {
      if (edit.kind === "title") session.project.meta.set("title", edit.title);
      if (edit.kind === "page_create")
        created = graph.addPage(edit.name as string).id;
      if (edit.kind === "page_rename")
        graph.updateNode(pageId, { name: edit.name as string });
      if (edit.kind === "page_delete") graph.deleteNode(pageId);
      if (edit.kind === "page_order")
        graph.updateNode(graph.rootId, { childIds: edit.ids as string[] });
      if (edit.kind === "image_settings" || edit.kind === "media_settings") {
        const mediaKind =
          edit.kind === "media_settings" ? String(edit.mediaKind) : "image";
        transact(session.project, origin, () => {
          const prevModels = session.project.settings.get("models");
          const nextModels =
            prevModels && typeof prevModels === "object" && !Array.isArray(prevModels)
              ? { ...(prevModels as Record<string, unknown>), [mediaKind]: edit.model }
              : { [mediaKind]: edit.model };
          const prevParams = session.project.settings.get("params");
          const nextParams =
            prevParams && typeof prevParams === "object" && !Array.isArray(prevParams)
              ? { ...(prevParams as Record<string, unknown>), [mediaKind]: edit.params }
              : { [mediaKind]: edit.params };
          session.project.settings.set("models", nextModels);
          session.project.settings.set("params", nextParams);
        });
      }
    }),
  );
  return {
    ...(created ? { id: created } : {}),
    update: encodeStateUpdate(session.project.doc, vector),
    history: session.personHistory.state(clientId),
  };
}
