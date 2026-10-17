import { decodeHarnessHostFrame } from '../../../../packages/core/src/harness-host/codec.js';
import harness from '../../../../packages/core/src/harness-host/protocol.schema.json' with { type: 'json' };
import { invalid, record, type Validator } from './schema.js';

interface Schema {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
}
const definitions = harness.definitions as unknown as Record<string, Schema>;
const keywords = new Set([
  '$ref', 'description', 'type', 'const', 'enum', 'anyOf', 'properties',
  'required', 'additionalProperties', 'items',
]);

/** Evaluate the closed keyword vocabulary used by the generated harness schema. */
function validate(schema: Schema, value: unknown, path: string): void {
  for (const key of Object.keys(schema)) {
    if (!keywords.has(key)) invalid(path, `supported generated schema keyword (${key})`);
  }
  if (schema.$ref) {
    const target = definitions[schema.$ref.replace('#/definitions/', '')];
    if (!target) invalid(path, `known schema reference ${schema.$ref}`);
    return validate(target, value, path);
  }
  if (schema.anyOf) {
    for (const variant of schema.anyOf) {
      try { validate(variant, value, path); return; } catch { /* Try the next authored union arm. */ }
    }
    invalid(path, 'one generated protocol union variant');
  }
  if ('const' in schema && value !== schema.const) invalid(path, String(schema.const));
  if (schema.enum && !schema.enum.includes(value)) invalid(path, schema.enum.join(' | '));
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length && !types.some((allowed) => allowed === type || (
    allowed === 'integer' && typeof value === 'number' && Number.isSafeInteger(value)
  ))) invalid(path, types.join(' | '));
  if (typeof value === 'number' && !Number.isFinite(value)) invalid(path, 'finite number');
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => validate(schema.items!, item, `${path}[${index}]`));
  }
  if (type !== 'object') return;
  const object = record(value, path);
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(object, key)) invalid(`${path}.${key}`, 'required field');
  }
  for (const [key, child] of Object.entries(object)) {
    const property = schema.properties?.[key];
    if (property) validate(property, child, `${path}.${key}`);
    else if (schema.additionalProperties === false) invalid(`${path}.${key}`, 'known protocol field');
    else if (typeof schema.additionalProperties === 'object') {
      validate(schema.additionalProperties, child, `${path}.${key}`);
    }
  }
}

export const harnessEvent: Validator = (value, path) => {
  validate(definitions.HarnessEventEnvelope!, value, path);
  const result = decodeHarnessHostFrame(JSON.stringify({ t: 'event', envelope: value }));
  if (!result.ok) invalid(path, `production harness frame (${result.error.reason})`);
};
