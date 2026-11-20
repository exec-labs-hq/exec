import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { getBlock, getBlockPreviewUrl, listBlocks } from '../../src/index.js';
import { EXPECTED_TWELVE_BLOCKS } from './blocks-fixtures.js';
import {
  BLOCKS_GOLDEN_DIR,
  BLOCKS_SRC_DIR,
  captureBlockFramesAtProgress,
  ensureExecMediaBinary,
  GOLDEN_PROGRESS_STEPS,
  MAX_GOLDEN_DIFF_RATIO,
  MAX_PREVIEW_BYTES,
  PREVIEW_HEIGHT_PX,
  PREVIEW_WIDTH_PX,
} from './capture-block-test-helper.js';
import { decodePngRgba, diffRgbaRatio, encodePngRgba } from './png-rgba.js';

let darwinExecMediaBin = '';
let cleanupExecMediaBin: () => void = () => {};

before(() => {
  if (process.platform === 'darwin') {
    const resolved = ensureExecMediaBinary();
    darwinExecMediaBin = resolved.binPath;
    cleanupExecMediaBin = resolved.cleanup;
  }
});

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

  const total = PREVIEW_WIDTH_PX * PREVIEW_HEIGHT_PX;
  const baseRgba = new Uint8Array(total * 4);
  for (let i = 0; i < total; i += 1) {
    baseRgba[i * 4] = 16;
    baseRgba[i * 4 + 1] = 24;
    baseRgba[i * 4 + 2] = 40;
    baseRgba[i * 4 + 3] = 255;
  }
  const pngA = decodePngRgba(encodePngRgba(PREVIEW_WIDTH_PX, PREVIEW_HEIGHT_PX, baseRgba));
  assert.equal(pngA.width, PREVIEW_WIDTH_PX);
  assert.equal(pngA.height, PREVIEW_HEIGHT_PX);
  assert.equal(diffRgbaRatio(pngA, pngA).ratio, 0);

  const driftedRgba = new Uint8Array(baseRgba);
  const changedCount = Math.ceil(total * 0.01);
  for (let i = 0; i < changedCount; i += 1) {
    driftedRgba[i * 4] = 240;
  }
  const pngB = decodePngRgba(encodePngRgba(PREVIEW_WIDTH_PX, PREVIEW_HEIGHT_PX, driftedRgba));
  const diff = diffRgbaRatio(pngA, pngB);
  assert.equal(diff.differingPixels, changedCount);
  assert.ok(diff.ratio > MAX_GOLDEN_DIFF_RATIO);
});

test('all 12 blocks mark previewPending: false and expose canonical preview URLs', () => {
  const rows = listBlocks();
  assert.equal(rows.length, 12);
  for (const row of rows) {
    assert.equal(row.previewPending, false, `Block "${row.id}" must mark previewPending: false`);
    assert.equal(getBlockPreviewUrl(row.id), `/studio/video/blocks/${row.id}/preview.png`);
  }
  assert.equal(getBlockPreviewUrl('unknown-block'), undefined);
});

for (const spec of EXPECTED_TWELVE_BLOCKS) {
  test(`block [${spec.id}]: preview.png exists, decodes as 320x180 PNG with visible pixels, and is < 30 KB`, () => {
    const previewPath = join(BLOCKS_SRC_DIR, spec.id, 'preview.png');
    assert.equal(existsSync(previewPath), true, `Missing preview image: ${previewPath}`);

    const bytes = readFileSync(previewPath);
    assert.ok(bytes.byteLength > 0, `${spec.id}/preview.png is empty`);
    assert.ok(
      bytes.byteLength < MAX_PREVIEW_BYTES,
      `${spec.id}/preview.png is ${bytes.byteLength} bytes (must be < ${MAX_PREVIEW_BYTES} bytes)`,
    );

    const decoded = decodePngRgba(bytes);
    assert.equal(decoded.width, PREVIEW_WIDTH_PX, `${spec.id}/preview.png width must be 320px`);
    assert.equal(decoded.height, PREVIEW_HEIGHT_PX, `${spec.id}/preview.png height must be 180px`);
    assert.ok(countVisiblePixels(decoded.rgba) > 100, `${spec.id}/preview.png has no visible content`);

    const meta = getBlock(spec.id);
    assert.equal(meta?.previewPending, false, `${spec.id} previewPending must be false`);
  });

  test(
    `block [${spec.id}]: 320px goldens exist at 0%, 50%, 100% and match exec-media capture within <= 0.5% pixel diff`,
    { timeout: 60_000 },
    () => {
      const goldenDecoded = GOLDEN_PROGRESS_STEPS.map((step) => {
        const goldenPath = join(BLOCKS_GOLDEN_DIR, spec.id, `${step.key}.png`);
        assert.equal(existsSync(goldenPath), true, `Missing golden image: ${goldenPath}`);
        const bytes = readFileSync(goldenPath);
        assert.ok(bytes.byteLength > 0 && bytes.byteLength < MAX_PREVIEW_BYTES * 2);
        const decoded = decodePngRgba(bytes);
        assert.equal(decoded.width, PREVIEW_WIDTH_PX, `${spec.id}/${step.key}.png width must be 320px`);
        assert.equal(decoded.height, PREVIEW_HEIGHT_PX, `${spec.id}/${step.key}.png height must be 180px`);
        return { step, decoded };
      });

      const d0to50 = diffRgbaRatio(goldenDecoded[0]!.decoded, goldenDecoded[1]!.decoded, 1);
      const d50to100 = diffRgbaRatio(goldenDecoded[1]!.decoded, goldenDecoded[2]!.decoded, 1);
      assert.ok(
        d0to50.differingPixels > 0 || d50to100.differingPixels > 0,
        `${spec.id} goldens at 0%, 50%, and 100% must show animation changes`,
      );

      if (process.platform !== 'darwin') return;

      const capturedBuffers = captureBlockFramesAtProgress(
        darwinExecMediaBin,
        spec.id,
        GOLDEN_PROGRESS_STEPS.map((s) => s.progress),
        PREVIEW_WIDTH_PX,
      );
      assert.equal(capturedBuffers.length, GOLDEN_PROGRESS_STEPS.length);

      for (let i = 0; i < GOLDEN_PROGRESS_STEPS.length; i += 1) {
        const { step, decoded: golden } = goldenDecoded[i]!;
        const rendered = decodePngRgba(capturedBuffers[i]!);
        assert.equal(rendered.width, PREVIEW_WIDTH_PX);
        assert.equal(rendered.height, PREVIEW_HEIGHT_PX);
        const diff = diffRgbaRatio(rendered, golden);
        assert.ok(
          diff.ratio <= MAX_GOLDEN_DIFF_RATIO,
          `${spec.id} at ${step.label} differed by ${(diff.ratio * 100).toFixed(3)}% (${diff.differingPixels}/${diff.totalPixels} px, limit 0.5%)`,
        );
      }
    },
  );
}
