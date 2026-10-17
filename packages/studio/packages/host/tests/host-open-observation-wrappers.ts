import { vi } from "vitest";
import * as Y from "yjs";
import { SceneGraph } from "@exec-studio/scene-graph";
import * as projectRead from "@exec-studio/project/read";
import * as projectGraph from "@exec-studio/sync/project-graph";
import * as binding from "@exec-studio/sync/binding";
import * as codec from "@exec-studio/sync/codec";
import * as editor from "@exec-studio/core/editor/create";
import * as layout from "@exec-studio/core/layout";
import * as session from "../src/session";
import * as sessionLoad from "../src/session-load";
import * as validation from "../src/document-validation";
import * as cache from "../src/cache";
import * as interrupted from "../src/ops/generation-recovery";
import { Projects } from "../src/projects";
import { OpenMeter } from "./host-open-observation-meter";

/** Every wrapper invokes the captured real export exactly once. No fake loader or graph. */
export function observeHostOpen(meter: OpenMeter): () => void {
  const read = projectRead.readProject;
  vi.spyOn(projectRead, "readProject").mockImplementation((...args) =>
    meter.async("canonicalRead", () => read(...args)),
  );
  const recover = cache.recoverCache;
  vi.spyOn(cache, "recoverCache").mockImplementation((...args) =>
    meter.async("cacheRecovery", async () => {
      const admission = await recover(...args);
      if (meter.active) meter.active.recoveryAccepted = admission !== undefined;
      return admission;
    }),
  );
  const save = cache.saveCache;
  vi.spyOn(cache, "saveCache").mockImplementation((...args) =>
    meter.async("cacheWrite", () => save(...args)),
  );
  const load = sessionLoad.loadSession;
  vi.spyOn(sessionLoad, "loadSession").mockImplementation((...args) =>
    meter.async("loadSession", () => load(...args)),
  );
  const validate = validation.validateDocument;
  vi.spyOn(validation, "validateDocument").mockImplementation((...args) =>
    meter.sync("validation", () => validate(...args)),
  );
  const graph = projectGraph.createProjectGraph;
  vi.spyOn(projectGraph, "createProjectGraph").mockImplementation((...args) =>
    meter.sync("graphProjection", () => graph(...args)),
  );
  const OriginalSession = session.ProjectSession;
  vi.spyOn(session, "ProjectSession").mockImplementation(
    function (...args: ConstructorParameters<typeof OriginalSession>) {
      const finish = meter.begin("sessionConstruction");
      try {
        // Vitest constructs implementations with its own new.target. Explicitly return the
        // original instance so its real prototype and private ownership fields remain intact.
        return new OriginalSession(...args);
      } finally {
        finish();
      }
    } as unknown as typeof OriginalSession,
  );
  const create = editor.createEditor;
  vi.spyOn(editor, "createEditor").mockImplementation((...args) =>
    meter.sync("editorConstruction", () => create(...args)),
  );
  const bind = binding.bindProjectGraph;
  vi.spyOn(binding, "bindProjectGraph").mockImplementation((...args) => {
    meter.bindingDepth++;
    try {
      const result = meter.sync("importedGraphBinding", () => bind(...args));
      const flush = result.flush;
      result.flush = () => meter.sync("bindingFlush", () => flush.call(result));
      return result;
    } finally {
      meter.bindingDepth--;
    }
  });
  const compute = layout.computeAllLayouts;
  vi.spyOn(layout, "computeAllLayouts").mockImplementation((...args) =>
    meter.sync("layout", () => compute(...args)),
  );
  const recoverInterrupted = interrupted.recoverInterrupted;
  vi.spyOn(interrupted, "recoverInterrupted").mockImplementation((...args) =>
    meter.sync("interruptedRecovery", () => recoverInterrupted(...args)),
  );
  const open = Projects.prototype.open;
  vi.spyOn(Projects.prototype, "open").mockImplementation(function (this: Projects, ...args) {
    return meter.async("projectsOpen", () => open.apply(this, args));
  });
  const createNode = SceneGraph.prototype.createNodeWithId;
  vi.spyOn(SceneGraph.prototype, "createNodeWithId").mockImplementation(function (this: SceneGraph, ...args) {
    meter.count("createNodeWithId");
    return createNode.apply(this, args);
  });
  const update = SceneGraph.prototype.updateNode;
  vi.spyOn(SceneGraph.prototype, "updateNode").mockImplementation(function (this: SceneGraph, ...args) {
    if (meter.bindingDepth) meter.count("bindingUpdateNode");
    return update.apply(this, args);
  });
  const encode = codec.encodeNodeForYjs;
  vi.spyOn(codec, "encodeNodeForYjs").mockImplementation((...args) =>
    meter.codec("encode", () => encode(...args)),
  );
  const decode = codec.decodeNodeFromYjs;
  vi.spyOn(codec, "decodeNodeFromYjs").mockImplementation((...args) =>
    meter.codec("decode", () => decode(...args)),
  );
  const clone = globalThis.structuredClone;
  // Avoid a spy's retained argument history for hundreds of thousands of field clones.
  globalThis.structuredClone = (value, options) => {
    if (meter.codecKind) {
      const type = typeof value;
      const primitive = value === null ||
        type === "undefined" || type === "string" || type === "number" ||
        type === "boolean" || type === "bigint";
      meter.count(`${meter.codecKind}${primitive ? "PrimitiveClone" : "CompoundClone"}`);
    }
    return clone(value, options);
  };
  const snapshot = Y.encodeStateAsUpdate;
  vi.spyOn(Y, "encodeStateAsUpdate").mockImplementation((...args) =>
    meter.sync("stateEncode", () => snapshot(...args)),
  );
  return () => { globalThis.structuredClone = clone; };
}
