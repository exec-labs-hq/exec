#!/usr/bin/env node

/**
 * build-block-previews.mjs
 * Renders 320 px (< 30 KB) preview.png files and 320 px golden frames (0%, 50%, 100%)
 * for all 12 motion blocks via `exec-media capture` (`frames` mode, discrete argv).
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BLOCKS_DIR,
  captureBlockFrames,
  GOLDENS_DIR,
  MAX_PREVIEW_BYTES,
  resolveExecMediaBinary,
  runTscBuild,
  VIDEO_ROOT,
  writeAtomicFile,
} from './capture-block-helper.mjs';

const GOLDEN_STEPS = [
  { key: '000', progress: 0 },
  { key: '050', progress: 0.5 },
  { key: '100', progress: 1 },
];

const PREVIEW_PROGRESS_OVERRIDES = {
  'transition-wipe-bar': 0.35,
  'ui-demo': 0.42,
};

function clearPreviewPendingMetadata(blockId) {
  let updatedEntry = false;
  const jsonPath = join(BLOCKS_DIR, blockId, 'block.json');
  const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
  if (parsed.previewPending !== false) {
    parsed.previewPending = false;
    writeAtomicFile(jsonPath, Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`, 'utf8'));
  }

  const entryPath = join(BLOCKS_DIR, blockId, 'entry.ts');
  const rawEntry = readFileSync(entryPath, 'utf8');
  if (rawEntry.includes('previewPending: true')) {
    const nextEntry = rawEntry.replace('previewPending: true', 'previewPending: false');
    writeAtomicFile(entryPath, Buffer.from(nextEntry, 'utf8'));
    updatedEntry = true;
  }
  return updatedEntry;
}

export async function buildBlockPreviews() {
  if (process.platform !== 'darwin') {
    throw new Error('build-block-previews requires macOS for exec-media WebKit capture.');
  }
  runTscBuild();
  const distUrl = pathToFileURL(join(VIDEO_ROOT, 'dist', 'index.js')).href;
  const videoPkg = await import(`${distUrl}?t=${Date.now()}`);
  const blocks = videoPkg.listBlocks({ limit: 50 });
  if (blocks.length !== 12) {
    throw new Error(`Expected 12 motion blocks, found ${blocks.length}.`);
  }

  const { binPath, cleanup } = resolveExecMediaBinary();
  let anyEntryUpdated = false;
  try {
    for (const meta of blocks) {
      const previewProgress = PREVIEW_PROGRESS_OVERRIDES[meta.id] ?? 0.5;
      const goldenFrames = captureBlockFrames(
        videoPkg,
        binPath,
        meta,
        GOLDEN_STEPS.map((s) => s.progress),
      );
      const previewFrames =
        meta.scope === 'full' && previewProgress === 0.5
          ? [goldenFrames[1]]
          : captureBlockFrames(videoPkg, binPath, meta, [previewProgress], {
              previewBackdrop: meta.scope === 'overlay',
            });
      const previewBytes = previewFrames[0];
      if (!previewBytes || previewBytes.byteLength >= MAX_PREVIEW_BYTES) {
        throw new Error(
          `Preview for "${meta.id}" is ${previewBytes ? previewBytes.byteLength : 0} bytes (budget < ${MAX_PREVIEW_BYTES}).`,
        );
      }

      writeAtomicFile(join(BLOCKS_DIR, meta.id, 'preview.png'), previewBytes);
      for (let i = 0; i < GOLDEN_STEPS.length; i += 1) {
        writeAtomicFile(join(GOLDENS_DIR, meta.id, `${GOLDEN_STEPS[i].key}.png`), goldenFrames[i]);
      }

      if (clearPreviewPendingMetadata(meta.id)) {
        anyEntryUpdated = true;
      }
      console.log(
        `[previews] ${meta.id}: preview.png (${previewBytes.byteLength} B) + goldens 000/050/100`,
      );
    }
  } finally {
    cleanup();
  }

  if (anyEntryUpdated) {
    runTscBuild();
  }
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  await buildBlockPreviews();
}
