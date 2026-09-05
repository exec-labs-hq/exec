/**
 * Bounded, cached rendering for diagram blocks.
 *
 * Diagram renderers are heavy, synchronous in places, and shared global objects
 * in the case of Mermaid. A plan with thirty diagrams that rendered them all at
 * once on open would freeze the window, so every render passes through here and
 * three bounds apply:
 *
 *   - at most `MAX_CONCURRENT` renders are in flight
 *   - a render that has not settled within `RENDER_BUDGET_MS` is abandoned
 *   - identical sources resolve from a small LRU instead of rendering twice
 *
 * The budget cannot interrupt a renderer that is busy inside a synchronous
 * loop; nothing in a single-threaded page can. What it does is stop the *block*
 * from waiting forever, so one pathological diagram degrades to one message
 * instead of a document that never finishes painting.
 */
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

/** Insertion-ordered, so the oldest key is always the first key. */
const cache = new Map<string, BlockRenderResult>();
const pending: (() => void)[] = [];
let active = 0;

function cacheKey(modality: BlockModality, source: string, dark: boolean): string {
  // Appearance is part of the key: a diagram rendered for a dark page is a
  // different artefact from the same diagram rendered for a light one.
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

/** Take the next queued render, if the concurrency budget allows one. */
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

/** A result already in the cache, for painting without a frame of placeholder. */
export function cachedRender(
  modality: BlockModality,
  source: string,
  context: BlockRenderContext,
): BlockRenderResult | null {
  return cache.get(cacheKey(modality, source, context.dark)) ?? null;
}

/**
 * Render `source` through `modality`, subject to the cache and the bounds.
 *
 * Always resolves. A renderer that rejects, times out, or returns unusable
 * output becomes a message the block can show, because a diagram that will not
 * draw is a normal state of a document someone is still writing.
 */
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
    // Refresh recency so a diagram being edited is not evicted by its own
    // intermediate states.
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

  // A timed-out render is not cached: the next attempt may well be under
  // budget once the queue is quiet, and caching the failure would make one
  // slow moment permanent for that diagram.
  if (result.kind === 'svg') remember(key, result);
  return result;
}

/**
 * Drop every cached render.
 *
 * Called when the appearance changes, so diagrams are redrawn against the new
 * palette rather than served from a cache keyed on the previous one.
 */
export function clearRenderCache(): void {
  cache.clear();
}
