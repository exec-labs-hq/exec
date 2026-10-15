export type LayerDropKind = "above" | "below" | "child";
export interface LayerDropRules {
  acceptsChildren: boolean;
  acceptsSiblings: boolean;
}

/** Exec presentation rule: top quarter above, bottom quarter below, middle child for containers. */
export function layerDropKind(
  offsetY: number,
  height: number,
  rules: LayerDropRules,
): LayerDropKind | null {
  if (height <= 0) return null;
  const ratio = offsetY / height;
  if (ratio < 0.25) return rules.acceptsSiblings ? "above" : null;
  if (ratio > 0.75) return rules.acceptsSiblings ? "below" : null;
  if (rules.acceptsChildren) return "child";
  if (!rules.acceptsSiblings) return null;
  return ratio < 0.5 ? "above" : "below";
}

/** Insert index inside the destination parent. */
export function layerDropIndex(kind: LayerDropKind, targetIndex: number, childCount: number): number {
  if (kind === "above") return targetIndex;
  if (kind === "below") return targetIndex + 1;
  return childCount;
}

/** Page order after moving `id` before `beforeId` (null = to the end). */
export function pageOrderAfterMove(
  ids: readonly string[],
  id: string,
  beforeId: string | null,
): string[] {
  const rest = ids.filter((item) => item !== id);
  const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
  if (at < 0) return [...ids];
  rest.splice(at, 0, id);
  return rest;
}
