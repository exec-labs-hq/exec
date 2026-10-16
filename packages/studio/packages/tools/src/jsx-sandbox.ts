import { randomInt } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { SceneGraph, SceneNode } from "@exec-studio/scene-graph";
import type { RenderResult } from "@exec-studio/design-jsx";
import { realmBundle } from "./realm-bundle";
import { workerBundle } from "./worker-bundle";
import { resolveRenderPlacement } from "@exec-studio/core/design-jsx/placement";
import { encodeNode, decodeNode } from "./realm-codec";
import { CanvasInputError, fieldPath, isInvalidReason } from "./invalid-input";
function encode(_key: string, value: unknown) {
  return value instanceof Uint8Array ? { $studioBinary: [...value] } : value;
}
export function decodeRealm(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeRealm);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length === 1 && Array.isArray(record.$studioBinary))
      return new Uint8Array(record.$studioBinary as number[]);
    return Object.fromEntries(
      Object.entries(record).map(([key, child]) => [key, decodeRealm(child)]),
    );
  }
  return value;
}
export interface RenderSandboxResult {
  nodes: SceneNode[];
  roots: RenderResult[];
  result: unknown;
}
export async function renderSandbox(
  graph: SceneGraph,
  pageId: string,
  args: Record<string, unknown>,
): Promise<RenderSandboxResult> {
  const [bundle, bootstrap] = await Promise.all([realmBundle(), workerBundle()]);
  const input = JSON.stringify(
    {
      root: graph.rootId,
      pageId,
      args,
      placement: resolveRenderPlacement(graph, args, pageId),
      session: randomInt(2, 0x10000),
      nodes: [...graph.nodes.values()].map(encodeNode),
      variables: [...graph.variables.values()],
      collections: [...graph.variableCollections.values()],
    },
    encode,
  );
  if (Buffer.byteLength(input) > 64 * 1024 * 1024)
    throw new Error("Canvas render input is too large");
  return new Promise((resolve, reject) => {
    const worker = new Worker(bootstrap, {
      eval: true,
      execArgv: [],
      workerData: { bundle, input },
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 32,
        stackSizeMb: 4,
      },
    });
    let settled = false;
    const finish = (error?: Error, value?: RenderSandboxResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void worker.terminate();
      if (error) reject(error);
      else resolve(value!);
    };
    const timeout = setTimeout(
      () => finish(new Error("Canvas render timed out")),
      6000,
    );
    worker.once("error", () =>
      finish(new Error("Canvas render could not complete")),
    );
    worker.once("exit", () => finish(new Error("Canvas render stopped")));
    worker.once("message", (message: unknown) => {
      try {
        if (
          typeof message !== "string" ||
          Buffer.byteLength(message) > 64 * 1024 * 1024
        )
          throw new Error();
        const value = decodeRealm(
          JSON.parse(message),
        ) as RenderSandboxResult & { ok: boolean; reason?: unknown; field?: unknown };
        if (value.ok === false && isInvalidReason(value.reason)) {
          const field = typeof value.field === "string" ? fieldPath([value.field]) : undefined;
          finish(new CanvasInputError(value.reason, field, "Canvas JSX could not render"));
          return;
        }
        if (
          !value.ok ||
          !Array.isArray(value.nodes) ||
          !Array.isArray(value.roots) ||
          value.roots.length > 10000 ||
          value.nodes.length > 100000
        )
          throw new Error();
        value.nodes = value.nodes.map((node) =>
          decodeNode(node as unknown as Record<string, unknown>),
        );
        finish(undefined, value);
      } catch {
        finish(new Error("Canvas JSX could not render"));
      }
    });
  });
}
