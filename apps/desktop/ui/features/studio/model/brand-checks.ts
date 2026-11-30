import { normalizeHex, type BrandKit } from './brand.js';

/** WCAG AA for normal text. Anything lower is hard to read for many people. */
export const MIN_CONTRAST = 4.5;

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** The WCAG contrast ratio of two hex colors, or null when either is not valid hex. */
export function contrastRatio(a: string, b: string): number | null {
  const [first, second] = [normalizeHex(a), normalizeHex(b)];
  if (!first || !second) return null;
  const [light, dark] = [luminance(first), luminance(second)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Advice only. A brand is the person's call, so nothing here ever blocks a save. */
export function brandWarnings(kit: Pick<BrandKit, 'colors' | 'font'>, installed: readonly string[] | null): string[] {
  const warnings: string[] = [];
  const { text, background } = kit.colors;
  const ratio = text && background ? contrastRatio(text, background) : null;
  if (ratio !== null && ratio < MIN_CONTRAST) {
    warnings.push(`Text on background is hard to read (${ratio.toFixed(1)} to 1). Aim for ${MIN_CONTRAST} or more.`);
  }
  const font = kit.font.trim();
  // An empty list means the installed fonts could not be read, so nothing can be said about this one.
  if (font && installed && installed.length > 0 && !installed.some((family) => family.toLowerCase() === font.toLowerCase())) {
    warnings.push(`${font} is not installed on this Mac, so exports will use another font.`);
  }
  return warnings;
}
