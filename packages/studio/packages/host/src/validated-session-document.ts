import type { SceneGraph } from "@exec-studio/scene-graph";
import type { ProjectDoc } from "@exec-studio/sync";
import { validateDocument } from "./document-validation";

/** One fully validated document and its exact graph, owned by one session. */
export class ValidatedSessionDocument {
  #pair: { project: ProjectDoc; graph: SceneGraph } | undefined;
  #project: ProjectDoc;
  #destroyed = false;

  constructor(project: ProjectDoc) {
    const graph = validateDocument(project);
    this.#project = project;
    this.#pair = { project, graph };
  }

  static consume(admission: ValidatedSessionDocument) {
    const pair = admission.#pair;
    if (!pair) throw new Error("Canvas document admission is no longer available");
    admission.#pair = undefined;
    return pair;
  }

  /** The loading owner calls this if construction fails before session ownership. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#pair = undefined;
    this.#project.doc.destroy();
  }
}
