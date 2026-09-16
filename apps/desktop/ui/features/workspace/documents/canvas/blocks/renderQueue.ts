/** Bounded, cached rendering for diagram blocks. */
import { contentHash } from '../structure/hash.js';
import {
  MAX_BLOCK_SOURCE_BYTES,
  type BlockModality,
  type BlockRenderContext,
  type BlockRenderResult,
} from './registry.js';

const MAX_CONCURRENT = 2;
const RENDER_BUDGET_MS = 1200;
const CACHE_LIMIT = 32;

const cache = new Map<string, BlockRenderResult>();
const pending: (() => void)[] = [];
let active = 0;

function cacheKey(modality: BlockModality, source: string, dark: boolean): string {
  return `${modality.id}:${dark ? 'd' : 'l'}:${contentHash(source)}`;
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

function pump(): void {
  while (active < MAX_CONCURRENT && pending.length > 0) {
    const start = pending.shift();
    start?.();
  }
}

function schedule<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pending.push(() => {
      active += 1;
      work()
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    });
    pump();
  });
}

/** A result already in the cache, for painting without a placeholder frame. */
export function cachedRender(
  modality: BlockModality,
  source: string,
  context: BlockRenderContext,
): BlockRenderResult | null {
  return cache.get(cacheKey(modality, source, context.dark)) ?? null;
}

/** Render a bounded block and always return content or an explanatory error. */
export async function renderBlock(
  modality: BlockModality,
  source: string,
  context: BlockRenderContext,
): Promise<BlockRenderResult> {
  if (source.length > MAX_BLOCK_SOURCE_BYTES) {
    return { kind: 'error', message: 'This diagram is too large to preview.' };
  }

  const key = cacheKey(modality, source, context.dark);
  const hit = cache.get(key);
  if (hit) {
    remember(key, hit);
    return hit;
  }

  let timer = 0;
  const budget = new Promise<BlockRenderResult>((resolve) => {
    timer = window.setTimeout(
      () => resolve({ kind: 'error', message: 'This diagram took too long to draw.' }),
      RENDER_BUDGET_MS,
    );
  });

  const result = await Promise.race([
    schedule(() => modality.render(source, context)).catch(
      (): BlockRenderResult => ({ kind: 'error', message: 'This diagram could not be drawn.' }),
    ),
    budget,
  ]);
  window.clearTimeout(timer);

  if (result.kind === 'svg') remember(key, result);
  return result;
}

/** Drop every cached render when the appearance changes. */
export function clearRenderCache(): void {
  cache.clear();
}
