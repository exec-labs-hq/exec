import { isDeepStrictEqual } from 'node:util';
import { isRecord } from './wire.js';

/**
 * Pi's provider adapters send only top-level `properties` and `required` to the
 * model and drop `oneOf`/`anyOf`. A native schema whose properties live only in
 * its branches therefore reaches the model as an empty object, and the model
 * guesses argument shapes (for example a string for an object field).
 * This adds a read-only projection of the branch properties at the top level.
 * The original `oneOf`/`anyOf` and every other keyword stay untouched, so the
 * native schema remains the validation authority.
 */
export function projectBranchProperties(schema: Record<string, unknown>): Record<string, unknown> {
  if (isRecord(schema.properties)) return schema;
  const branches = [schema.oneOf, schema.anyOf].find(Array.isArray) as unknown[] | undefined;
  if (!branches?.length) return schema;
  const merged = new Map<string, unknown[]>();
  for (const branch of branches) {
    if (!isRecord(branch) || !isRecord(branch.properties)) continue;
    for (const [key, value] of Object.entries(branch.properties)) {
      const seen = merged.get(key) ?? [];
      if (!seen.some((item) => isDeepStrictEqual(item, value))) seen.push(value);
      merged.set(key, seen);
    }
  }
  if (merged.size === 0) return schema;
  const properties: Record<string, unknown> = {};
  for (const [key, variants] of merged) {
    properties[key] = variants.length === 1 ? variants[0] : { anyOf: variants };
  }
  return { ...schema, properties };
}
