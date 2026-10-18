/** Bounded synchronous LRU cache for diagram blocks. */
import {
  type BlockModality,
  type BlockRenderContext,
  type BlockRenderResult,
} from './registry.js';

const CACHE_LIMIT = 50;

const cache = new Map<string, BlockRenderResult>();

export function diagramFonts(): { fontFamily?: string; fontFamilyMono?: string } {
  if (typeof document === 'undefined') return {};
  const style = document.documentElement.style;
  const fontFamily =
    style.getPropertyValue('--ui-font').trim()
    || style.getPropertyValue('--font-sans-family').trim()
    || undefined;
  const fontFamilyMono =
    style.getPropertyValue('--mono-font').trim()
    || style.getPropertyValue('--font-mono-family').trim()
    || undefined;
  return { fontFamily, fontFamilyMono };
}

function cacheKey(modality: BlockModality, source: string): string {
  const fonts = diagramFonts();
  return `${modality.id}\0${fonts.fontFamily ?? ''}\0${fonts.fontFamilyMono ?? ''}\0${source}`;
}

function remember(key: string, result: BlockRenderResult): void {
  cache.delete(key);
  cache.set(key, result);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/** A result already in the cache, for painting without a placeholder frame. */
export function cachedRender(
  modality: BlockModality,
  source: string,
  _context?: BlockRenderContext,
): BlockRenderResult | null {
  const key = cacheKey(modality, source);
  const hit = cache.get(key);
  if (!hit) return null;
  remember(key, hit);
  return hit;
}

/** Synchronously render a diagram block and cache both valid SVGs and errors. */
export function renderBlockSync(
  modality: BlockModality,
  source: string,
  context?: BlockRenderContext,
): BlockRenderResult {
  const key = cacheKey(modality, source);
  const hit = cache.get(key);
  if (hit) {
    remember(key, hit);
    return hit;
  }

  const result = modality.render(source, context);
  remember(key, result);
  return result;
}

/** Async wrapper around `renderBlockSync` for callers expecting a Promise. */
export async function renderBlock(
  modality: BlockModality,
  source: string,
  context?: BlockRenderContext,
): Promise<BlockRenderResult> {
  return renderBlockSync(modality, source, context);
}

/** Drop every cached render. */
export function clearRenderCache(): void {
  cache.clear();
}
