/** Small explicit wire schemas. Golden values never determine a field's type. */
export type Validator = (value: unknown, path: string) => void;
type Shape = Readonly<Record<string, Validator>>;

export function invalid(path: string, expected: string): never {
  throw new Error(`${path}: expected ${expected}`);
}
export function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'object');
  return value as Record<string, unknown>;
}
export const text: Validator = (v, p) => { if (typeof v !== 'string') invalid(p, 'string'); };
export const boolean: Validator = (v, p) => { if (typeof v !== 'boolean') invalid(p, 'boolean'); };
export const number: Validator = (v, p) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) invalid(p, 'finite number');
};
export const integer: Validator = (v, p) => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) invalid(p, 'safe integer');
};
export const count: Validator = (v, p) => {
  integer(v, p);
  if ((v as number) < 0) invalid(p, 'nonnegative integer');
};
export const id: Validator = (v, p) => {
  text(v, p);
  if (!(v as string).trim()) invalid(p, 'nonempty identifier');
};
export const nullable = (check: Validator): Validator => (v, p) => { if (v !== null) check(v, p); };
export const oneOf = (...allowed: readonly string[]): Validator => (v, p) => {
  if (typeof v !== 'string' || !allowed.includes(v)) invalid(p, allowed.join(' | '));
};
export const array = (check: Validator): Validator => (v, p) => {
  if (!Array.isArray(v)) invalid(p, 'array');
  v.forEach((item, index) => check(item, `${p}[${index}]`));
};
export const tuple = (...checks: readonly Validator[]): Validator => (v, p) => {
  if (!Array.isArray(v) || v.length !== checks.length) invalid(p, `tuple of ${checks.length} items`);
  checks.forEach((check, index) => check(v[index], `${p}[${index}]`));
};
export const dictionary = (check: Validator): Validator => (v, p) => {
  for (const [key, item] of Object.entries(record(v, p))) check(item, `${p}.${key}`);
};
export const object = (required: Shape, optional: Shape = {}): Validator => (v, p) => {
  const value = record(v, p);
  for (const [key, check] of Object.entries(required)) {
    if (!Object.hasOwn(value, key)) invalid(`${p}.${key}`, 'required field');
    check(value[key], `${p}.${key}`);
  }
  for (const key of Object.keys(value)) {
    if (Object.hasOwn(required, key)) continue;
    if (!Object.hasOwn(optional, key)) invalid(`${p}.${key}`, 'known field');
    optional[key]!(value[key], `${p}.${key}`);
  }
};
/** Rust serde_json::Value fields intentionally admit any finite JSON value. */
export const json: Validator = (v, p) => {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
  if (typeof v === 'number') return number(v, p);
  if (Array.isArray(v)) return array(json)(v, p);
  dictionary(json)(v, p);
};
export const decoded = (check: Validator, decoder: (value: unknown) => unknown): Validator => (v, p) => {
  check(v, p);
  decoder(v);
};
