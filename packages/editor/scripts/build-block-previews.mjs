#!/usr/bin/env node

/**
 * build-block-previews.mjs
 * Renders the 320 px preview.png files shown in the motion block gallery.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BLOCKS_DIR,
  captureBlockFrames,
  previewBudget,
  previewProgress,
  resolveExecMediaBinary,
  runTscBuild,
  VIDEO_ROOT,
  writeAtomicFile,
} from './capture-block-helper.mjs';

function clearPreviewPendingMetadata(blockId) {
  let updatedEntry = false;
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
  if (blocks.length === 0) {
    throw new Error('No motion blocks found to preview.');
  }

  const { binPath, cleanup } = resolveExecMediaBinary();
  let anyEntryUpdated = false;
  try {
    for (const meta of blocks) {
      const [previewBytes] = captureBlockFrames(videoPkg, binPath, meta, [previewProgress(meta.id)], {
        previewBackdrop: meta.scope === 'overlay',
      });
      if (!previewBytes || previewBytes.byteLength >= previewBudget(meta)) {
        throw new Error(
          `Preview for "${meta.id}" is ${previewBytes ? previewBytes.byteLength : 0} bytes (budget < ${previewBudget(meta)}).`,
        );
      }

      writeAtomicFile(join(BLOCKS_DIR, meta.id, 'preview.png'), previewBytes);
      if (clearPreviewPendingMetadata(meta.id)) {
        anyEntryUpdated = true;
      }
      console.log(
        `[previews] ${meta.id}: preview.png (${previewBytes.byteLength} B)`,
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
