import { describe, expect, it } from 'vitest';
import { findingRows, plainDetail } from '../model/finding-copy.js';

const HASH = 'ac05d9462ee4dd32c449e967334a398dd01a4671';

describe('finding copy', () => {
  it('removes content hashes from what a person reads', () => {
    expect(plainDetail(`Motion asset "${HASH}" is missing.`)).toBe('Motion asset is missing.');
    expect(plainDetail(`Media file for clip "mot_1" (${HASH}) is missing on disk.`)).toBe('Media file for clip "mot_1" is missing on disk.');
  });

  it('merges the same finding across clips, puts errors first, and names the problem in plain words', () => {
    const rows = findingRows([
      { level: 'warn', code: 'muted_track', message: 'Track "Voice" (trk_v) is muted while holding clips.' },
      { level: 'error', code: 'missing_media', clip: 'mot_1', message: `Motion asset "${HASH}" is missing.` },
      { level: 'error', code: 'missing_media', clip: 'mot_2', message: `Motion asset "${HASH.replace('a', 'b')}" is missing.` },
      { level: 'error', code: 'missing_media', clip: 'mot_2', message: `Motion asset "${HASH}" is missing.` },
    ]);
    expect(rows.map((r) => [r.level, r.title, r.clips])).toEqual([['error', 'A file is missing', ['mot_1', 'mot_2']], ['warn', 'A track is muted', []]]);
  });
});
