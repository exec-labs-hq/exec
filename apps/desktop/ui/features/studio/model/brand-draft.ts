import { BRAND_COLORS, normalizeHex, type BrandColorName, type BrandKit } from './brand.js';

/** What the Style dialog edits: colors as typed text, so a half-typed value is not lost. */
export interface BrandDraft {
  colors: Record<BrandColorName, string>;
  font: string;
  /** Id of the canvas image layer that is the logo, or empty. */
  logo: string;
}

export const draftOf = (kit: BrandKit): BrandDraft => ({
  colors: Object.fromEntries(BRAND_COLORS.map(({ name }) => [name, kit.colors[name] ?? ''])) as BrandDraft['colors'],
  font: kit.font,
  logo: kit.logo,
});

const comparable = (value: string): string => normalizeHex(value) ?? value.trim().toLowerCase();

/** The colors that are typed but are not valid hex. Blank is valid: it removes the color. */
export function invalidColors(draft: BrandDraft): BrandColorName[] {
  return BRAND_COLORS.map(({ name }) => name).filter((name) => draft.colors[name].trim() !== '' && normalizeHex(draft.colors[name]) === null);
}

export function draftChanged(draft: BrandDraft, baseline: BrandDraft): boolean {
  return draft.font.trim() !== baseline.font.trim()
    || draft.logo !== baseline.logo
    || BRAND_COLORS.some(({ name }) => comparable(draft.colors[name]) !== comparable(baseline.colors[name]));
}

/**
 * The brand to write: `current` with only the fields the person changed replaced. Anything someone else set
 * while the dialog was open, and the brand voice the dialog does not edit, is kept as it is.
 */
export function mergeDraft(current: BrandKit, draft: BrandDraft, baseline: BrandDraft): BrandKit {
  const colors = { ...current.colors };
  for (const { name } of BRAND_COLORS) {
    if (comparable(draft.colors[name]) === comparable(baseline.colors[name])) continue;
    const hex = normalizeHex(draft.colors[name]);
    if (hex) colors[name] = hex;
    else delete colors[name];
  }
  return {
    ...current,
    colors,
    font: draft.font.trim() !== baseline.font.trim() ? draft.font.trim() : current.font,
    logo: draft.logo !== baseline.logo ? draft.logo : current.logo,
  };
}
