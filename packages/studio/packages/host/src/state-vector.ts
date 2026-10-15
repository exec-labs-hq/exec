import * as Y from "yjs";
import { HostError } from "./errors";

/** Protocol parsing has already enforced canonical, bounded base64. */
export function readStateVector(value?: string): Uint8Array | undefined {
  if (value === undefined) return undefined;
  const vector = new Uint8Array(Buffer.from(value, "base64"));
  try {
    // Decode before mutating the document or its person history.
    Y.decodeStateVector(vector);
    return vector;
  } catch {
    throw new HostError("invalid_arguments", "Canvas state vector is invalid.");
  }
}

export function encodeStateUpdate(doc: Y.Doc, vector?: Uint8Array): string {
  return Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64");
}
