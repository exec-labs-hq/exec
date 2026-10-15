import { isEqual } from "es-toolkit/predicate";
import {
  createDefaultNode,
  serializeInstanceOverrideState,
  deserializeInstanceOverrideState,
  type SceneNode,
} from "@exec-studio/scene-graph";

export function encodeNode(node: SceneNode) {
  const defaults = createDefaultNode(() => node.id, node.type);
  return Object.fromEntries(
    Object.entries(node)
      .filter(
        ([key, value]) =>
          key === "id" ||
          key === "type" ||
          (key !== "textPicture" &&
            !isEqual(value, defaults[key as keyof SceneNode])),
      )
      .map(([key, value]) => [
        key,
        key === "instanceOverrides"
          ? serializeInstanceOverrideState(node.instanceOverrides)
          : value,
      ]),
  );
}

export function decodeNode(raw: Record<string, unknown>): SceneNode {
  const node = createDefaultNode(
    () => String(raw.id),
    raw.type as SceneNode["type"],
    raw,
  );
  if (Object.hasOwn(raw, "instanceOverrides"))
    node.instanceOverrides = deserializeInstanceOverrideState(
      raw.instanceOverrides,
    );
  return node;
}
