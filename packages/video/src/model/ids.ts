export const TIMELINE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/u;
export const SHA1_HEX_RE = /^[a-f0-9]{40}$/u;

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

export function isValidTimelineId(id: string): boolean {
  return TIMELINE_ID_RE.test(id);
}

export function formatTimelineId(bytes: Uint8Array, size = 12): string {
  let out = '';
  for (let i = 0; i < size; i++) {
    const byte = bytes[i] ?? 0;
    out += ALPHABET[byte & 63] ?? 'A';
  }
  return out;
}

export function createTimelineId(
  size = 12,
  fillRandom?: (target: Uint8Array) => Uint8Array,
): string {
  const bytes = new Uint8Array(size);
  const webCrypto = (
    globalThis as { crypto?: { getRandomValues?: (buf: Uint8Array) => Uint8Array } }
  ).crypto;
  if (fillRandom) {
    fillRandom(bytes);
  } else if (webCrypto?.getRandomValues) {
    webCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < size; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return formatTimelineId(bytes, size);
}
