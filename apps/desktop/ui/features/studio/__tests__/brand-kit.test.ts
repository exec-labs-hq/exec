import { describe, expect, it } from 'vitest';
import {
  brandContextLine, isEmptyBrand, normalizeHex, readBrand, writeBrand,
} from '../model/brand.js';
import { fakeStore } from './brand-store.js';

describe('brand kit', () => {
  it('normalizes only hex colors, to lowercase six digits', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex(' #F4EFE6 ')).toBe('#f4efe6');
    expect(normalizeHex('red')).toBeNull();
    expect(normalizeHex('#12')).toBeNull();
    expect(normalizeHex('rgb(1,2,3)')).toBeNull();
  });

  it('writes the names the motion blocks already read, in one undo step, and reads them back', () => {
    const { store, variables, batches } = fakeStore();
    writeBrand(store, { colors: { primary: '#d97757', background: '#f4efe6' }, font: 'Fraunces', voice: 'Calm, precise.', logo: '' });
    expect(batches).toEqual(['Update brand']);
    const names = [...variables.values()].map((v) => `${v.type}:${v.name}`).sort();
    expect(names).toEqual(['COLOR:background', 'COLOR:primary', 'STRING:brand voice', 'STRING:font']);
    expect(readBrand(store)).toEqual({ colors: { primary: '#d97757', background: '#f4efe6' }, font: 'Fraunces', voice: 'Calm, precise.', logo: '' });
  });

  it('updates in place so bindings survive, and removes a cleared field', () => {
    const { store, variables } = fakeStore();
    writeBrand(store, { colors: { primary: '#d97757', accent: '#111111' }, font: 'Inter', voice: '', logo: '' });
    const primary = [...variables.values()].find((v) => v.name === 'primary')!;
    writeBrand(store, { colors: { primary: '#000000' }, font: '', voice: '', logo: '' });
    expect([...variables.values()].find((v) => v.name === 'primary')!.id).toBe(primary.id);
    expect(readBrand(store)).toEqual({ colors: { primary: '#000000' }, font: '', voice: '', logo: '' });
    expect([...variables.values()].some((v) => v.name === 'accent' || v.name === 'font')).toBe(false);
  });

  it('keeps one Brand collection across writes', () => {
    const { store, collections } = fakeStore();
    writeBrand(store, { colors: { primary: '#d97757' }, font: '', voice: '', logo: '' });
    writeBrand(store, { colors: { primary: '#d97757', accent: '#222222' }, font: '', voice: '', logo: '' });
    expect([...collections.values()].map((c) => c.name)).toEqual(['Brand']);
  });

  it('tells the agent what the brand is and where the values live, or nothing when empty', () => {
    expect(isEmptyBrand({ colors: {}, font: '', voice: '', logo: '' })).toBe(true);
    expect(brandContextLine({ colors: {}, font: '', voice: '', logo: '' })).toBeNull();
    const line = brandContextLine({ colors: { primary: '#d97757', text: '#1a1a1a' }, font: 'Fraunces', voice: 'Calm,\n precise "always"', logo: '' })!;
    expect(line).toContain('primary #d97757');
    expect(line).toContain('text #1a1a1a');
    expect(line).toContain('font "Fraunces"');
    expect(line).toContain("Voice: Calm, precise 'always'");
    expect(line).toContain('var(--brand-primary)');
    expect(line).toContain('name the font in font-family');
    expect(line).not.toContain('\n');
  });
});

describe('brand logo', () => {
  it('is stored as a layer id, handed to the agent, and dropped once the layer is deleted', () => {
    const { store, nodes } = fakeStore();
    nodes.set('1:42', 'Logo');
    writeBrand(store, { colors: {}, font: '', voice: '', logo: '1:42' });
    const kit = readBrand(store);
    expect(kit.logo).toBe('1:42');
    expect(isEmptyBrand(kit)).toBe(false);
    expect(brandContextLine(kit)).toContain('logo is the canvas image layer id 1:42');
    expect(brandContextLine(kit)).toContain('logo param of logo-sting and end-card');
    nodes.delete('1:42');
    expect(readBrand(store).logo).toBe('');
  });
});

describe('brand in the chat context', () => {
  const base = { title: 'Reel', projectId: 'cp_1', draft: false, snapshot: null };
  it('adds the brand line to the canvas context so any agent in the chat sees it', async () => {
    const { canvasChatContext } = await import('../composer/model/chat-context.js');
    const withBrand = canvasChatContext({ ...base, brand: { colors: { primary: '#d97757' }, font: 'Fraunces', voice: '', logo: '' } });
    expect(withBrand.text).toContain('Brand guidelines');
    expect(withBrand.text).toContain('primary #d97757');
    expect(canvasChatContext({ ...base, brand: null }).text).not.toContain('Brand guidelines');
    expect(canvasChatContext(base).text).not.toContain('Brand guidelines');
  });
});
