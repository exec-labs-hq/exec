const KEY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const KEY_PREFIX = 'EX-';

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function encodeKey(hash: number, length: number): string {
  let value = hash >>> 0;
  let out = '';
  for (let index = 0; index < length; index += 1) {
    out = KEY_ALPHABET[value % 32] + out;
    value = Math.floor(value / 32);
  }
  return out;
}

export function planKey(planId: string, length = 4): string {
  return KEY_PREFIX + encodeKey(fnv1a32(planId), length);
}

export function planKeys(planIds: readonly string[]): Map<string, string> {
  const keys = new Map<string, string>();
  let pending = [[...new Set(planIds)]];
  for (let length = 4; length <= 7 && pending.length > 0; length += 1) {
    const nextPending: string[][] = [];
    for (const group of pending) {
      const groupsByKey = new Map<string, string[]>();
      for (const id of group) {
        const key = planKey(id, length);
        const ids = groupsByKey.get(key);
        if (ids) ids.push(id);
        else groupsByKey.set(key, [id]);
      }
      for (const [key, ids] of groupsByKey) {
        if (ids.length === 1) keys.set(ids[0]!, key);
        else nextPending.push(ids);
      }
    }
    pending = nextPending;
  }
  for (const group of pending) {
    for (const id of group) keys.set(id, KEY_PREFIX + id.toUpperCase());
  }
  return keys;
}
