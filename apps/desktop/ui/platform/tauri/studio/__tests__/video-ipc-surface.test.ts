import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = resolve(import.meta.dirname, '..');
const read = (name: string) => readFileSync(resolve(dir, name), 'utf8');
const VIDEO_WRAPPERS = ['media.ts', 'media-lease.ts', 'media-derived.ts', 'media-motion.ts', 'media-range.ts', 'timeline.ts', 'export.ts', 'generation.ts', 'media-models.ts'];

describe('Canvas Video IPC wrappers never carry media paths or media bytes', () => {
  it('has no path-like argument keys (the export folder is the one user-picked destination)', () => {
    for (const name of VIDEO_WRAPPERS) {
      const source = read(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const keys = [...source.matchAll(/\b(file_path|filePath|src_path|source_path|media_path|abs_path|absolute_path)\b\s*[:?]/g)].map((m) => m[1]);
      expect(keys, name).toEqual([]);
      if (name !== 'export.ts') expect(source, name).not.toMatch(/\bfolder\s*[:?]/);
    }
  });

  it('never sends base64 or ArrayBuffer media payloads over invoke', () => {
    for (const name of VIDEO_WRAPPERS) {
      const source = read(name);
      expect(source, name).not.toMatch(/btoa\(|toString\('base64'\)|readAsDataURL/);
    }
  });

  it('adds no VITE secret variable to the video or studio surfaces', () => {
    for (const name of [...VIDEO_WRAPPERS, 'activity.ts', 'runs.ts']) {
      expect(read(name), name).not.toMatch(/import\.meta\.env\.VITE_[A-Z_]*(KEY|SECRET|TOKEN)/);
    }
  });
});
