import { describe, expect, it } from 'vitest';
import { brandWarnings, contrastRatio } from '../model/brand-checks.js';
import { draftChanged, draftOf, invalidColors, mergeDraft } from '../model/brand-draft.js';
import { normalizeHex, type BrandKit } from '../model/brand.js';

const kit = (over: Partial<BrandKit> = {}): BrandKit => ({ colors: { primary: '#d97757', text: '#141413' }, font: 'Inter', voice: 'Calm.', logo: '', ...over });

describe('brand draft', () => {
  it('normalizes trimmed hex colors with or without a leading hash', () => {
    expect(normalizeHex('  #112233  ')).toBe('#112233');
    expect(normalizeHex('112233')).toBe('#112233');
    expect(normalizeHex('  AABBCC ')).toBe('#aabbcc');
  });

  it('starts equal to the brand, with unset colors blank', () => {
    const draft = draftOf(kit());
    expect(draft.colors).toEqual({ primary: '#d97757', accent: '', background: '', text: '#141413' });
    expect(draftChanged(draft, draftOf(kit()))).toBe(false);
  });

  it('treats case and short hex as the same color, and a real edit as a change', () => {
    const base = draftOf(kit());
    expect(draftChanged({ ...base, colors: { ...base.colors, primary: '#D97757' } }, base)).toBe(false);
    expect(draftChanged({ ...base, colors: { ...base.colors, primary: '#000' } }, base)).toBe(true);
    expect(draftChanged({ ...base, font: ' Inter ' }, base)).toBe(false);
    expect(draftChanged({ ...base, font: 'Lora' }, base)).toBe(true);
  });

  it('names typed colors that are not hex, and lets blank through', () => {
    const base = draftOf(kit());
    expect(invalidColors({ ...base, colors: { ...base.colors, accent: 'red', background: '' } })).toEqual(['accent']);
    expect(invalidColors({ ...base, colors: { ...base.colors, accent: '#12' } })).toEqual(['accent']);
    expect(invalidColors(base)).toEqual([]);
  });

  it('writes only what the person changed, keeping what changed elsewhere meanwhile and the voice', () => {
    const baseline = draftOf(kit());
    const draft = { ...baseline, colors: { ...baseline.colors, accent: '#6A9BCC', text: '' } };
    const current = kit({ colors: { primary: '#111111', text: '#141413' }, voice: 'Edited elsewhere.' });
    const merged = mergeDraft(current, draft, baseline);
    expect(merged.colors).toEqual({ primary: '#111111', accent: '#6a9bcc' });
    expect(merged.voice).toBe('Edited elsewhere.');
    expect(merged.font).toBe('Inter');
  });

  it('can clear the logo and change the font', () => {
    const baseline = draftOf(kit({ logo: 'node-1' }));
    const merged = mergeDraft(kit({ logo: 'node-1' }), { ...baseline, logo: '', font: 'Lora' }, baseline);
    expect(merged).toMatchObject({ logo: '', font: 'Lora' });
  });
});

describe('brand checks', () => {
  it('computes the WCAG ratio and refuses invalid colors', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#777', '#777')).toBe(1);
    expect(contrastRatio('red', '#fff')).toBeNull();
  });

  it('warns about unreadable text and a font that is not installed, and only then', () => {
    expect(brandWarnings({ colors: { text: '#777777', background: '#888888' }, font: '' }, null)[0]).toContain('hard to read');
    expect(brandWarnings({ colors: { text: '#141413', background: '#faf9f5' }, font: 'Inter' }, ['Inter', 'Lora'])).toEqual([]);
    expect(brandWarnings({ colors: {}, font: 'Fraunces' }, ['Inter'])[0]).toContain('Fraunces is not installed');
    expect(brandWarnings({ colors: {}, font: 'fraunces' }, ['Fraunces'])).toEqual([]);
  });

  it('says nothing about a font when the installed list could not be read', () => {
    expect(brandWarnings({ colors: {}, font: 'Fraunces' }, null)).toEqual([]);
    expect(brandWarnings({ colors: {}, font: 'Fraunces' }, [])).toEqual([]);
  });
});
