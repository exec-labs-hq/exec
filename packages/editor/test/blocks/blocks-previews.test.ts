import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import * as video from '../../src/index.js';
import { EXPECTED_BLOCKS } from './blocks-fixtures.js';
import {
  BLOCKS_DIR,
  captureBlockFrames,
  PREVIEW_WIDTH,
  previewBudget,
  previewProgress,
  resolveExecMediaBinary,
} from '../../scripts/capture-block-helper.mjs';
import { decodePngRgba, diffRgbaRatio, encodePngRgba } from './png-rgba.js';

const PREVIEW_HEIGHT = 180;
const MAX_PREVIEW_DIFF_RATIO = 0.005;
// Blurred gradients differ by a few levels between GPU and software rendering (aurora-curtain measured
// at most 17 of 255 on a virtualized runner). A wrong color, shape or position differs by far more.
const PREVIEW_CHANNEL_TOLERANCE = 24;

let darwinExecMediaBin: string | null = null;
let darwinExecMediaError: unknown = null;
let cleanupExecMediaBin: () => void = () => {};

function getDarwinExecMediaBin(): string {
  if (darwinExecMediaError !== null) throw darwinExecMediaError;
  if (darwinExecMediaBin !== null) return darwinExecMediaBin;
  try {
    const resolved = resolveExecMediaBinary();
    darwinExecMediaBin = resolved.binPath;
    cleanupExecMediaBin = resolved.cleanup;
    return darwinExecMediaBin;
  } catch (error) {
    darwinExecMediaError = error;
    throw error;
  }
}

after(() => {
  cleanupExecMediaBin();
});

function countVisiblePixels(rgba: Uint8Array): number {
  let visible = 0;
  for (let i = 3; i < rgba.byteLength; i += 4) {
    if ((rgba[i] ?? 0) > 8) visible += 1;
  }
  return visible;
}

test('PNG RGBA decoder and pixel diff helper reject corrupt bytes and detect > 0.5% pixel drift', () => {
  assert.throws(() => decodePngRgba(Buffer.from('not-a-png')), /Invalid PNG signature/);

  const total = PREVIEW_WIDTH * PREVIEW_HEIGHT;
  const baseRgba = new Uint8Array(total * 4);
  for (let i = 0; i < total; i += 1) {
    baseRgba[i * 4] = 16;
    baseRgba[i * 4 + 1] = 24;
    baseRgba[i * 4 + 2] = 40;
    baseRgba[i * 4 + 3] = 255;
  }
  const pngA = decodePngRgba(encodePngRgba(PREVIEW_WIDTH, PREVIEW_HEIGHT, baseRgba));
  assert.equal(pngA.width, PREVIEW_WIDTH);
  assert.equal(pngA.height, PREVIEW_HEIGHT);
  assert.equal(diffRgbaRatio(pngA, pngA).ratio, 0);

  const driftedRgba = new Uint8Array(baseRgba);
  const changedCount = Math.ceil(total * 0.01);
  for (let i = 0; i < changedCount; i += 1) {
    driftedRgba[i * 4] = 240;
  }
  const pngB = decodePngRgba(encodePngRgba(PREVIEW_WIDTH, PREVIEW_HEIGHT, driftedRgba));
  const diff = diffRgbaRatio(pngA, pngB);
  assert.equal(diff.differingPixels, changedCount);
  assert.ok(diff.ratio > MAX_PREVIEW_DIFF_RATIO);
});

test('all gallery blocks mark previewPending: false and expose canonical preview URLs', () => {
  const rows = video.listBlocks();
  assert.equal(rows.length, EXPECTED_BLOCKS.length);
  for (const row of rows) {
    assert.equal(row.previewPending, false, `Block "${row.id}" must mark previewPending: false`);
    assert.equal(video.getBlockPreviewUrl(row.id), `/studio/video/blocks/${row.id}/preview.png`);
  }
  assert.equal(video.getBlockPreviewUrl('unknown-block'), '');
  assert.equal(video.getBlockPreviewUrl('editable-scene'), '');
  for (const retiredId of ['agent-relay', 'decision-tree', 'nyt-graph', 'orbit-launch']) {
    assert.equal(video.getBlockPreviewUrl(retiredId), '', `Non-gallery block "${retiredId}" must return empty preview URL`);
    assert.equal(existsSync(join(BLOCKS_DIR, retiredId, 'preview.png')), false, `"${retiredId}/preview.png" must be absent`);
  }
  for (const removedId of ['decision-tree', 'nyt-graph', 'orbit-launch']) {
    assert.equal(video.getBlock(removedId), undefined, `Removed demo composition "${removedId}" must not be registered`);
  }
});

for (const spec of EXPECTED_BLOCKS) {
  test(`block [${spec.id}]: preview.png exists, decodes as 320x180 PNG with visible pixels, and is under its size budget`, () => {
    const previewPath = join(BLOCKS_DIR, spec.id, 'preview.png');
    assert.equal(existsSync(previewPath), true, `Missing preview image: ${previewPath}`);

    const meta = video.getBlock(spec.id)!;
    const bytes = readFileSync(previewPath);
    assert.ok(bytes.byteLength > 0, `${spec.id}/preview.png is empty`);
    assert.ok(
      bytes.byteLength < previewBudget(meta),
      `${spec.id}/preview.png is ${bytes.byteLength} bytes, over its family budget`,
    );

    const decoded = decodePngRgba(bytes);
    assert.equal(decoded.width, PREVIEW_WIDTH, `${spec.id}/preview.png width must be 320px`);
    assert.equal(decoded.height, PREVIEW_HEIGHT, `${spec.id}/preview.png height must be 180px`);
    assert.ok(countVisiblePixels(decoded.rgba) > 100, `${spec.id}/preview.png has no visible content`);

    assert.equal(meta?.previewPending, false, `${spec.id} previewPending must be false`);
  });

  test(
    `block [${spec.id}]: animates in WebKit and matches its shipped preview`,
    { timeout: 60_000, skip: process.platform !== 'darwin' },
    () => {
      const meta = video.getBlock(spec.id)!;
      const progress = previewProgress(spec.id);
      const frames = captureBlockFrames(video, getDarwinExecMediaBin(), meta, [0, progress, 1], {
        previewBackdrop: meta.scope === 'overlay',
      }).map(decodePngRgba);
      for (const frame of frames) {
        assert.equal(frame.width, PREVIEW_WIDTH);
        assert.equal(frame.height, PREVIEW_HEIGHT);
      }
      const [first, preview, last] = frames;
      assert.ok(
        diffRgbaRatio(first!, preview!, 1).differingPixels > 0 ||
          diffRgbaRatio(preview!, last!, 1).differingPixels > 0,
        `${spec.id} should change between sampled frames`,
      );
      const shipped = decodePngRgba(readFileSync(join(BLOCKS_DIR, spec.id, 'preview.png')));
      const diff = diffRgbaRatio(preview!, shipped, PREVIEW_CHANNEL_TOLERANCE);
      // CI sets this so a mismatch on a different machine can be inspected, not guessed at.
      const evidenceDir = process.env.EXEC_BLOCK_PREVIEW_EVIDENCE_DIR;
      if (evidenceDir && diff.ratio > MAX_PREVIEW_DIFF_RATIO) {
        mkdirSync(evidenceDir, { recursive: true });
        writeFileSync(join(evidenceDir, `${spec.id}.actual.png`), encodePngRgba(preview!.width, preview!.height, preview!.rgba));
      }
      assert.ok(
        diff.ratio <= MAX_PREVIEW_DIFF_RATIO,
        `${spec.id} shipped preview differed by ${(diff.ratio * 100).toFixed(3)}% (limit 0.5%)`,
      );
    },
  );
}
