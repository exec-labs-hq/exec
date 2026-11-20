import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lintHyperframeHtml } from '@hyperframes/lint';
import * as videoPkg from '../../src/index.js';
import * as blocksPkg from '../../src/blocks/index.js';
import { lintMotionFragment, sanitizeMotionHtml, utf8ByteLength, validateMotionParams } from '../../src/index.js';
import {
  compileBlockOnTimeline,
  EXPECTED_TWELVE_BLOCKS,
  makeAlternateParamValue,
  runCompiledMotionInDom,
  TEST_BRAND,
} from './blocks-fixtures.js';

const BLOCKS_SRC_DIR = fileURLToPath(new URL('../../src/blocks', import.meta.url));
const MAX_BLOCK_BYTES = 40 * 1024;

type BlocksApi = {
  listBlocks: (filter?: { family?: string; query?: string; limit?: number }) => Array<Record<string, unknown>>;
  getBlock: (id: string) => Record<string, unknown> | undefined;
  getBlockTemplateHtml: (id: string) => string | undefined;
  instantiate: (
    id: string,
    paramsOrOpts?: Record<string, unknown>,
    ctx?: Record<string, unknown>,
  ) => { html: string; paramDefs: videoPkg.ParamDef[]; params: Record<string, videoPkg.ParamValue> };
  validateUiDemoSteps: (
    raw: unknown,
    opts?: { availableNames?: readonly string[]; durationSec?: number },
  ) => { ok: boolean; steps: unknown[]; problems: videoPkg.MotionFinding[]; findings: videoPkg.MotionFinding[] };
};

const api = blocksPkg as unknown as BlocksApi;
const rootApi = videoPkg as unknown as BlocksApi;

test('blocks barrel and root package export listBlocks, getBlock, instantiate, and validateUiDemoSteps', () => {
  assert.equal(typeof api.listBlocks, 'function');
  assert.equal(typeof api.getBlock, 'function');
  assert.equal(typeof api.instantiate, 'function');
  assert.equal(typeof api.validateUiDemoSteps, 'function');
  assert.equal(rootApi.listBlocks, api.listBlocks);
  assert.equal(rootApi.getBlock, api.getBlock);
  assert.equal(rootApi.instantiate, api.instantiate);
  assert.equal(rootApi.validateUiDemoSteps, api.validateUiDemoSteps);
});

test('listBlocks filters by family and query, caps at <= 50 metadata-only rows, and marks previewPending: true', () => {
  const all = api.listBlocks();
  assert.equal(all.length, 12);
  assert.deepEqual(
    all.map((b) => b.id),
    EXPECTED_TWELVE_BLOCKS.map((b) => b.id),
  );

  for (const row of all) {
    assert.equal('html' in row, false, `listBlocks row "${String(row.id)}" must be metadata-only (no html)`);
    assert.equal(row.previewPending, true, `Block "${String(row.id)}" must set previewPending: true until SL14`);
  }

  const titles = api.listBlocks({ family: 'title' });
  assert.deepEqual(titles.map((b) => b.id), ['title-kinetic', 'title-stack']);

  const brand = api.listBlocks({ family: 'brand' });
  assert.deepEqual(brand.map((b) => b.id), ['quote-card', 'logo-sting', 'end-card']);

  const queried = api.listBlocks({ query: 'lower third' });
  assert.deepEqual(queried.map((b) => b.id), ['lower-third-bar']);

  const byParam = api.listBlocks({ query: 'countup' });
  assert.deepEqual(byParam.map((b) => b.id), ['stat-countup']);

  assert.equal(api.listBlocks({ limit: 3 }).length, 3);
  assert.equal(api.listBlocks({ limit: 0 }).length, 0);
  assert.ok(api.listBlocks({ limit: 500 }).length <= 50);

  assert.equal(api.getBlock('nonexistent-block'), undefined);
  assert.throws(() => api.instantiate('nonexistent-block'), /not found|unknown/i);
});

for (const spec of EXPECTED_TWELVE_BLOCKS) {
  test(`block [${spec.id}]: on-disk block.json & index.html parity, < 40 KiB, sanitizeMotionHtml, and 0-warning lintMotionFragment`, () => {
    const meta = api.getBlock(spec.id) as {
      id: string;
      family: string;
      defaultMs: number;
      minMs: number;
      maxMs: number;
      previewPending: boolean;
      aspects: string[];
      params: videoPkg.ParamDef[];
    };
    assert.ok(meta, `getBlock("${spec.id}") must exist`);
    assert.equal(meta.family, spec.family);
    assert.equal(meta.defaultMs, spec.defaultMs);
    assert.equal(meta.previewPending, true);
    assert.ok(meta.aspects.includes('16:9') && meta.aspects.includes('9:16'));
    assert.deepEqual(meta.params.map((p) => p.key), [...spec.params]);

    const jsonPath = join(BLOCKS_SRC_DIR, spec.id, 'block.json');
    const htmlPath = join(BLOCKS_SRC_DIR, spec.id, 'index.html');
    assert.ok(existsSync(jsonPath), `Missing ${jsonPath}`);
    assert.ok(existsSync(htmlPath), `Missing ${htmlPath}`);

    const diskMeta = JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown;
    assert.deepEqual(diskMeta, meta, `block.json on disk must match getBlock("${spec.id}")`);

    const diskHtml = readFileSync(htmlPath, 'utf8');
    assert.equal(diskHtml.trim(), api.getBlockTemplateHtml(spec.id)?.trim(), `${spec.id}/index.html must match entry.ts`);
    assert.equal(diskHtml.includes('\u2014'), false, `${spec.id}/index.html must contain 0 U+2014 em dashes`);
    assert.ok(utf8ByteLength(diskHtml) < MAX_BLOCK_BYTES, `${spec.id} raw html must be < 40 KiB`);

    const inst = api.instantiate(spec.id, {}, { width: 1920, height: 1080 });
    assert.ok(utf8ByteLength(inst.html) < MAX_BLOCK_BYTES, `${spec.id} instantiated html must be < 40 KiB`);

    for (const candidateHtml of [diskHtml, inst.html]) {
      const sanitized = sanitizeMotionHtml(candidateHtml);
      assert.equal(sanitized.ok, true, `${spec.id} sanitize failed: ${JSON.stringify(sanitized.findings)}`);
      assert.equal(sanitized.findings.length, 0);

      const lintDefault = lintMotionFragment(candidateHtml, {
        paramDefs: meta.params,
        durationSec: meta.defaultMs / 1000,
        fps: 30,
        maxBytes: MAX_BLOCK_BYTES,
      });
      assert.deepEqual(lintDefault, [], `${spec.id} lint findings at defaultMs: ${JSON.stringify(lintDefault)}`);

      const lintMin = lintMotionFragment(candidateHtml, {
        paramDefs: meta.params,
        durationSec: meta.minMs / 1000,
        fps: 30,
        maxBytes: MAX_BLOCK_BYTES,
      });
      assert.deepEqual(lintMin, [], `${spec.id} lint findings at minMs: ${JSON.stringify(lintMin)}`);
    }
  });

  test(`block [${spec.id}]: every declared paramDef is referenced and changes instantiated + compiled + DOM output`, () => {
    const base = api.instantiate(spec.id, {}, { width: 1920, height: 1080 });
    assert.equal(validateMotionParams(base.paramDefs, base.params).ok, true);
    const baseCompiled = compileBlockOnTimeline({
      blockId: spec.id,
      html: base.html,
      paramDefs: base.paramDefs,
      params: base.params,
      width: 1920,
      height: 1080,
    });
    const baseDom = runCompiledMotionInDom(baseCompiled.html, (spec.defaultMs / 1000) * 0.5);
    assert.equal(baseDom.timelineRegistered, true, `${spec.id} must register window.__timelines[compId]`);

    for (const def of base.paramDefs) {
      const referencedInFragment =
        base.html.includes(`ExecKit.param('${def.key}'`) ||
        base.html.includes(`ExecKit.param("${def.key}"`) ||
        base.html.includes(`--p-${def.key}`);
      assert.equal(referencedInFragment, true, `${spec.id} must reference param "${def.key}"`);

      const altVal = makeAlternateParamValue(def);
      assert.notEqual(altVal, def.default);

      const modified = api.instantiate(spec.id, { [def.key]: altVal }, { width: 1920, height: 1080 });
      assert.equal(modified.params[def.key], altVal);
      assert.notEqual(modified.html, base.html, `${spec.id} param "${def.key}" must change instantiated html`);

      const modCompiled = compileBlockOnTimeline({
        blockId: spec.id,
        html: modified.html,
        paramDefs: modified.paramDefs,
        params: modified.params,
        width: 1920,
        height: 1080,
      });
      assert.notEqual(modCompiled.html, baseCompiled.html, `${spec.id} param "${def.key}" must change compiled html`);
      const modDom = runCompiledMotionInDom(modCompiled.html, (spec.defaultMs / 1000) * 0.5);
      assert.equal(modDom.timelineRegistered, true);
      assert.notEqual(modDom.hostHtml, baseDom.hostHtml, `${spec.id} param "${def.key}" must change live DOM output`);
    }
  });

  test(`block [${spec.id}]: instantiates & compiles at 16:9 (1920x1080) and 9:16 (1080x1920) with brand colors & fonts`, async () => {
    const durF = Math.max(18, Math.round((spec.defaultMs / 1000) * 30));
    const wide = api.instantiate(spec.id, { width: 1920, height: 1080, brand: TEST_BRAND });
    const tall = api.instantiate(spec.id, {}, { width: 1080, height: 1920, brand: TEST_BRAND });

    assert.ok(wide.html.includes('Space Grotesk'), `${spec.id} must apply brand font family`);
    assert.ok(wide.html.includes('data-aspect="16:9"'), `${spec.id} 16:9 instantiation must mark aspect`);
    assert.ok(tall.html.includes('data-aspect="9:16"'), `${spec.id} 9:16 instantiation must mark aspect`);

    const hasColorDef = wide.paramDefs.some((d) => d.type === 'color');
    if (hasColorDef) {
      const brandColorSet = new Set(Object.values(TEST_BRAND.colors));
      assert.ok(
        wide.paramDefs.some((d) => d.type === 'color' && brandColorSet.has(String(wide.params[d.key]))),
        `${spec.id} must apply brand colors to default color parameters`,
      );
    }

    for (const [variant, w, h] of [
      [wide, 1920, 1080],
      [tall, 1080, 1920],
    ] as const) {
      const compiled1 = compileBlockOnTimeline({
        blockId: spec.id,
        html: variant.html,
        paramDefs: variant.paramDefs,
        params: variant.params,
        width: w,
        height: h,
        durF,
        brand: TEST_BRAND,
      });
      const compiled2 = compileBlockOnTimeline({
        blockId: spec.id,
        html: variant.html,
        paramDefs: variant.paramDefs,
        params: variant.params,
        width: w,
        height: h,
        durF,
        brand: TEST_BRAND,
      });
      assert.equal(compiled1.html, compiled2.html);
      assert.ok(compiled1.html.includes(`data-width="${w}"`));
      assert.ok(compiled1.html.includes(`data-height="${h}"`));
      assert.ok(compiled1.html.includes('font-family: "Space Grotesk"'));
      assert.equal(compiled1.html.includes('$ID'), false);
      assert.equal(compiled1.html.includes('$W'), false);
      assert.equal(compiled1.html.includes('$H'), false);

      const hf = await lintHyperframeHtml(compiled1.html, { host: 'studio' });
      assert.equal(hf.errorCount, 0, `${spec.id} (${w}x${h}) HyperFrames lint errors: ${JSON.stringify(hf.findings)}`);

      const dom = runCompiledMotionInDom(compiled1.html, (spec.defaultMs / 1000) * 0.5);
      assert.equal(dom.timelineRegistered, true);
    }
  });
}

test('validateUiDemoSteps accepts valid move, click, type, scroll, zoom, and highlight steps and rejects malformed steps', () => {
  const validSteps = [
    { t: 0.2, do: 'move', to: { name: 'EmailInput' }, dur: 0.6 },
    { t: 0.9, do: 'click', on: { name: 'EmailInput' } },
    { t: 1.1, do: 'type', into: { name: 'EmailInput' }, text: 'alex@exec.app', cps: 16 },
    { t: 2.3, do: 'scroll', by: 240, dur: 0.7 },
    { t: 3.2, do: 'zoom', to: { selector: '.pricing-card' }, scale: 1.4, dur: 0.6 },
    { t: 4.1, do: 'highlight', on: { x: 420, y: 260 }, label: 'Instant checkout', dur: 0.9 },
    { t: 5.2, do: 'zoom', to: null, scale: 1, dur: 0.5 },
  ];

  const fromArray = api.validateUiDemoSteps(validSteps, { availableNames: ['EmailInput', 'SubmitBtn'] });
  assert.equal(fromArray.ok, true, JSON.stringify(fromArray.findings));
  assert.equal(fromArray.steps.length, 7);

  const fromJson = api.validateUiDemoSteps(JSON.stringify(validSteps));
  assert.equal(fromJson.ok, true);
  assert.deepEqual(fromJson.steps, fromArray.steps);

  const badCases: unknown[] = [
    '{not-json',
    '{"not":"an-array"}',
    Array.from({ length: 65 }, (_, i) => ({ t: i * 0.1, do: 'scroll', by: 10 })),
    [{ t: -0.5, do: 'scroll', by: 100 }],
    [{ t: 0.2, do: 'hover', on: { name: 'Btn' } }],
    [{ t: 0.2, do: 'move', to: {} }],
    [{ t: 0.2, do: 'click', on: { x: 100 } }],
    [{ t: 0.2, do: 'type', into: { name: 'Input' }, text: '' }],
    [{ t: 0.2, do: 'scroll', by: Number.NaN }],
    [{ t: 0.2, do: 'zoom', to: null, scale: 0 }],
    [{ t: 0.2, do: 'zoom', scale: 1.5 }],
    [{ t: 0.2, do: 'highlight', on: { name: '' } }],
  ];
  for (const bad of badCases) {
    const res = api.validateUiDemoSteps(bad);
    assert.equal(res.ok, false, `Expected malformed steps to fail: ${JSON.stringify(bad)}`);
    assert.ok(res.findings.some((f) => f.level === 'error'));
  }

  const missingLayer = api.validateUiDemoSteps([{ t: 0.3, do: 'click', on: { name: 'GhostButton' } }], {
    availableNames: ['PrimaryCTA', 'EmailField'],
  });
  assert.equal(missingLayer.ok, false);
  assert.ok(missingLayer.findings.some((f) => f.message.includes('PrimaryCTA') && f.message.includes('EmailField')));

  const dollarSafe = api.instantiate('stat-countup', { prefix: '$&', label: "Revenue $'100$$" });
  assert.equal(sanitizeMotionHtml(dollarSafe.html).ok, true);
  assert.equal(dollarSafe.html.includes('data-aspect="16:9">100'), false);

  const withFrameMarkup = api.instantiate('ui-demo', {}, { frameHtml: '<div data-name="HeroCTA">$99 Plan</div>' });
  assert.ok(withFrameMarkup.html.includes('data-name="HeroCTA"'));
  const hostileFrame = api.instantiate('ui-demo', {}, { frameHtml: '<img src="x" onerror="alert(1)">' });
  assert.equal(hostileFrame.html.includes('onerror'), false);
});
