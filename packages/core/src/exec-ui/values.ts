import { MAX_SCENE_SAY_CHARS } from './catalog.js';
import type { UiValue } from './types.js';

/** Raised for anything the view language refuses to evaluate. The caller drops the one element involved. */
export class UiExprError extends Error {}
/** Raised when a view exhausts its shared AST-node and loop step budget. */
export class UiStepLimitError extends Error {}
/** Single cap for string values, formatted display output, and text props (matches MAX_EXPRESSION_LENGTH = 2,000; max observed in DB corpus is 224). */
export const MAX_TEXT_PROP = 2_000;

export function boundedText(value: string): string {
  if (value.length > MAX_TEXT_PROP) throw new UiExprError('Text is too long');
  return value;
}

const isObject = (value: UiValue | undefined): value is { [key: string]: UiValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A JSON-shaped object with no prototype, so `__proto__` and `constructor` are ordinary keys. */
export const plainObject = (): { [key: string]: UiValue } => Object.create(null) as { [key: string]: UiValue };

export function truthy(value: UiValue | undefined): boolean {
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  return !(value === false || value === null || value === undefined || value === '');
}

/** Text a value is shown as. Numbers drop float noise, so `0.1 + 0.2` reads `0.3`. */
function scalarDisplay(value: UiValue | undefined): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 1e10) / 1e10) : '-';
  if (typeof value === 'boolean') return String(value);
  return '';
}

function appendArrayDisplay(items: readonly UiValue[], out: { text: string; truncated: boolean }): void {
  for (let i = 0; i < items.length; i += 1) {
    if (i > 0) {
      if (out.text.length + 2 > MAX_TEXT_PROP) {
        out.text += ', '.slice(0, MAX_TEXT_PROP - out.text.length);
        out.truncated = true;
        return;
      }
      out.text += ', ';
    }
    const item = items[i];
    if (Array.isArray(item)) {
      appendArrayDisplay(item, out);
      if (out.truncated) return;
    } else {
      const piece = scalarDisplay(item);
      if (out.text.length + piece.length > MAX_TEXT_PROP) {
        out.text += piece.slice(0, MAX_TEXT_PROP - out.text.length);
        out.truncated = true;
        return;
      }
      out.text += piece;
    }
  }
}

export function display(value: UiValue | undefined): string {
  if (!Array.isArray(value)) {
    const text = scalarDisplay(value);
    return text.length <= MAX_TEXT_PROP ? text : text.slice(0, MAX_TEXT_PROP);
  }
  const out = { text: '', truncated: false };
  appendArrayDisplay(value, out);
  return out.text;
}

export function checkedDisplay(value: UiValue | undefined): string {
  if (!Array.isArray(value)) return boundedText(scalarDisplay(value));
  const out = { text: '', truncated: false };
  appendArrayDisplay(value, out);
  if (out.truncated) throw new UiExprError('Text is too long');
  return out.text;
}

/** Member access that can only reach own data: array and string length, array index, own object keys. */
export function readProperty(target: UiValue | undefined, key: UiValue | undefined): UiValue {
  if ((Array.isArray(target) || typeof target === 'string') && key === 'length') return target.length;
  if (Array.isArray(target) && typeof key === 'number') return target[key] ?? null;
  if (isObject(target) && typeof key === 'string' && Object.hasOwn(target, key)) return target[key] ?? null;
  return null;
}

export const isList = (value: UiValue | undefined): value is UiValue[] => Array.isArray(value);
export const asRecord = (value: UiValue | undefined): { [key: string]: UiValue } | null => (isObject(value) ? value : null);

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const SPEECH_TAG = /<\/?[A-Za-z][\w-]*(?:\s[^>]*)?>/g;

function decodeSpeechEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return ENTITIES[body] ?? full;
  });
}

/** Strips markup tags, decodes entities, and clips speech at the last whole word within `maxChars`. */
export function prepareSpeechText(
  raw: string,
  maxChars: number = MAX_SCENE_SAY_CHARS,
): { text: string; shortened: boolean } {
  const stripTags = (input: string): string => input.replace(/<(?:br|p|div|li)\b[^>]*>/gi, ' ').replace(SPEECH_TAG, '');
  const stripped = stripTags(decodeSpeechEntities(stripTags(raw)));
  const cleaned = stripped.replace(/\s+/g, ' ').trim();
  const chars = [...cleaned];
  if (chars.length <= maxChars) return { text: cleaned, shortened: false };
  if (chars[maxChars] === ' ') {
    return { text: chars.slice(0, maxChars).join('').trimEnd(), shortened: true };
  }
  const window = chars.slice(0, maxChars);
  const lastSpace = window.lastIndexOf(' ');
  const cut = lastSpace > 0 ? window.slice(0, lastSpace) : window;
  return { text: cut.join('').trimEnd(), shortened: true };
}
