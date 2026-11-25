import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { HANDLED_IMPORT_ISSUE_CODES } from '../model/import-notice.js';
import {
  MAX_DISPLAY_NAME_CHARS,
  MAX_IMPORT_FILES,
  NATIVE_AUDIO_MAX_BYTES,
  NATIVE_AUDIO_MAX_MIB,
  NATIVE_DIMENSION_MAX,
  NATIVE_FILE_MAX_BYTES,
  NATIVE_FILE_MAX_MIB,
  NATIVE_IMAGE_MAX_MP,
  NATIVE_IMAGE_MAX_PIXELS,
  NATIVE_VIDEO_MAX_BYTES,
  NATIVE_VIDEO_MAX_MIB,
  SUPPORTED_AUDIO_EXTENSIONS,
  SUPPORTED_IMPORT_EXTENSIONS,
  SUPPORTED_VIDEO_EXTENSIONS,
} from '../model/media-policy.js';

const repoRoot = resolve(import.meta.dirname, '../../../../../..');

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8');
}

function rustUnsignedConst(source: string, name: string): number {
  const match = source.match(new RegExp(`const\\s+${name}\\s*:\\s*(?:u64|usize)\\s*=\\s*([0-9_]+)\\s*;`));
  if (!match?.[1]) throw new Error(`Missing Rust constant ${name}`);
  return Number(match[1].replaceAll('_', ''));
}

function rustExtSlice(source: string, name: string): string[] {
  const extBlock = source.match(new RegExp(`const\\s+${name}\\s*:\\s*&\\[&str\\]\\s*=\\s*&\\[([^\\]]+)\\]`));
  expect(extBlock?.[1]).toBeDefined();
  return [...extBlock![1]!.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]!);
}

test('Rust media_registry, Studio Host media-limits, and Desktop UI media-policy stay in exact parity', () => {
  const rustRegistry = readRepoFile('apps/desktop/src-tauri/src/studio/media_registry/kinds.rs');
  const rustRaster = readRepoFile('apps/desktop/src-tauri/src/studio/raster.rs');
  const rustDiag = readRepoFile('apps/desktop/src-tauri/src/studio/import_diagnostics.rs');
  const hostLimits = readRepoFile('packages/studio/packages/host/src/media-limits.ts');

  expect(rustUnsignedConst(rustRegistry, 'MAX_FILE_MIB')).toBe(NATIVE_FILE_MAX_MIB);
  expect(NATIVE_FILE_MAX_BYTES).toBe(NATIVE_FILE_MAX_MIB * 1024 * 1024);
  expect(rustUnsignedConst(rustRegistry, 'MAX_AUDIO_MIB')).toBe(NATIVE_AUDIO_MAX_MIB);
  expect(NATIVE_AUDIO_MAX_BYTES).toBe(NATIVE_AUDIO_MAX_MIB * 1024 * 1024);
  expect(rustUnsignedConst(rustRegistry, 'MAX_VIDEO_MIB')).toBe(NATIVE_VIDEO_MAX_MIB);
  expect(NATIVE_VIDEO_MAX_BYTES).toBe(NATIVE_VIDEO_MAX_MIB * 1024 * 1024);
  expect(rustUnsignedConst(rustRegistry, 'MAX_IMAGE_MP')).toBe(NATIVE_IMAGE_MAX_MP);
  expect(NATIVE_IMAGE_MAX_PIXELS).toBe(NATIVE_IMAGE_MAX_MP * 1_000_000);
  expect(rustUnsignedConst(rustRegistry, 'MAX_IMAGE_SIDE')).toBe(NATIVE_DIMENSION_MAX);
  expect(rustUnsignedConst(rustRegistry, 'MAX_IMPORT_FILES')).toBe(MAX_IMPORT_FILES);
  expect(rustUnsignedConst(rustRegistry, 'MAX_DISPLAY_NAME_CHARS')).toBe(MAX_DISPLAY_NAME_CHARS);

  expect(rustExtSlice(rustRegistry, 'IMAGE_EXTENSIONS')).toEqual([...SUPPORTED_IMPORT_EXTENSIONS]);
  expect(rustExtSlice(rustRegistry, 'VIDEO_EXTENSIONS')).toEqual([...SUPPORTED_VIDEO_EXTENSIONS]);
  expect(rustExtSlice(rustRegistry, 'AUDIO_EXTENSIONS')).toEqual([...SUPPORTED_AUDIO_EXTENSIONS]);

  // Verify Studio Host media-limits.ts matches exact per-kind byte caps and image ceilings.
  expect(hostLimits).toContain('MAX_MEDIA_FILE_BYTES = 100 * 1024 * 1024');
  expect(hostLimits).toContain('MAX_AUDIO_FILE_BYTES = 512 * 1024 * 1024');
  expect(hostLimits).toContain('MAX_VIDEO_FILE_BYTES = 8 * 1024 * 1024 * 1024');
  expect(hostLimits).toContain('MAX_MEDIA_PIXELS = 64_000_000');
  expect(hostLimits).toContain('MAX_MEDIA_DIMENSION = 16_384');

  // Verify every user-facing RasterError + batch/video code has explicit UI copy in import-notice.ts.
  const codeBlock = rustRaster.match(/fn\s+code\(&self\)\s*->\s*&'static\s+str\s*\{([\s\S]*?)\n\s*\}/);
  expect(codeBlock?.[1]).toBeDefined();
  const rustCodes = [...codeBlock![1]!.matchAll(/=>\s*"([a-z_]+)"/g)]
    .map((m) => m[1]!)
    .filter((code) => code !== 'cancelled');
  expect(rustDiag).toContain('code: "too_many_files"');
  expect(rustDiag).toContain('code: "audio_requires_editor"');
  expect(new Set(HANDLED_IMPORT_ISSUE_CODES)).toEqual(
    new Set([...rustCodes, 'too_many_files', 'unsupported_video_format', 'audio_requires_editor']),
  );
});
