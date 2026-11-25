import type { ParamValue } from '../model/types.js';

export const MAX_MOTION_HTML_BYTES = 131_072;
export const MAX_MOTION_DOM_DEPTH = 32;

export type MotionFindingLevel = 'error' | 'warn';

export interface MotionFinding {
  level: MotionFindingLevel;
  code: string;
  line?: number;
  message: string;
  fix?: string;
}

export interface SanitizeResult {
  ok: boolean;
  html: string;
  problems: MotionFinding[];
  findings: MotionFinding[];
}

export interface MotionParamsValidation {
  ok: boolean;
  params: Record<string, ParamValue>;
  problems: MotionFinding[];
  findings: MotionFinding[];
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function lineAtOffset(source: string, offset: number): number {
  const end = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  for (let i = 0; i < end; i += 1) {
    if (source.charCodeAt(i) === 10) line += 1;
  }
  return line;
}
