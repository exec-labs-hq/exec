import { HostError } from "../errors";

/**
 * Storyboard identity comes from the caller, never from the payload: only a person approves a scene,
 * and a note is attributed to whoever sent it.
 */
export function bindStoryboardActor(ops: readonly unknown[], actor: string): readonly unknown[] {
  const person = actor.startsWith("person:");
  return ops.map((raw, index) => {
    const op = raw as { op?: unknown; edit?: { kind?: unknown } } | null;
    if (op?.op !== "storyboard" || !op.edit || typeof op.edit !== "object") return raw;
    if ((op.edit.kind === "approve" || op.edit.kind === "unapprove") && !person) {
      throw new HostError("invalid_arguments", `Op ${index}: only a person can approve or unapprove a storyboard scene.`);
    }
    if (op.edit.kind !== "comment") return raw;
    return { ...op, edit: { ...op.edit, by: person ? "person" : "agent" } };
  });
}
