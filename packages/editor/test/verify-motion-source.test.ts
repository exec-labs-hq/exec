import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateTimelineFindings } from '../src/model/verify.js';
import type { Timeline } from '../src/model/types.js';

const SOURCE = 'a'.repeat(40);
const IMAGE = 'b'.repeat(40);

const timeline = (assets: Record<string, { hash: string; ext: string }>): Timeline => ({
  settings: { width: 1920, height: 1080, fps: 30 },
  tracks: [{ id: 'trk_m1', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }],
  clips: [{
    id: 'mot_1', type: 'motion', track: 'trk_m1', start: 0, dur: 30, blockId: null,
    source: { hash: SOURCE, ext: 'html', bytes: 10 }, revision: 1, params: {}, paramDefs: [], assets, scope: 'overlay',  }],
}) as Timeline;

test('a motion source is a file next to the project, not a registered media record, so the registry never lists it', () => {
  const findings = evaluateTimelineFindings(timeline({}), { registeredHashes: new Set() });
  assert.deepEqual(findings.filter((f) => f.code === 'missing_media'), []);
});

test('a motion image asset is registered media, so one missing from the registry is still reported', () => {
  const findings = evaluateTimelineFindings(timeline({ logo: { hash: IMAGE, ext: 'png' } }), { registeredHashes: new Set() });
  assert.equal(findings.filter((f) => f.code === 'missing_media').length, 1);
  assert.match(findings[0]!.message, new RegExp(IMAGE));
});

test('motion .glb and .woff2 assets live beside the project like .motion3d/.html, so UI registeredHashes never flags them missing', () => {
  const glbHash = 'c'.repeat(40);
  const fontHash = 'd'.repeat(40);
  const findings = evaluateTimelineFindings(
    timeline({ device: { hash: glbHash, ext: 'glb' }, brandFont: { hash: fontHash, ext: 'woff2' } }),
    { registeredHashes: new Set() },
  );
  assert.deepEqual(findings.filter((f) => f.code === 'missing_media'), []);
});
