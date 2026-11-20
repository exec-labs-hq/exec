import * as v from "valibot";
import type { ProjectDoc } from "@exec-studio/sync";
import { HostError } from "./errors";
import { id } from "./schema";

export const nativeTargetSchema = v.strictObject({
  id,
  metadataOnly: v.optional(v.boolean(), false),
});
export type NativeTarget = v.InferInput<typeof nativeTargetSchema>;

export function verifyNativeTarget(project: ProjectDoc, target?: NativeTarget) {
  if (!target) return;
  if (target.id !== project.meta.get("id"))
    throw new HostError("not_found", "The requested canvas could not be found.");
}
