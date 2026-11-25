import { escapeSingleQuotedAttr, sanitizeTokenSlug } from '../compile/brand.js';
import { canonicalJson } from '../model/plan.js';
import type { ParamDef, ParamValue } from '../model/types.js';
import { sanitizeMotionHtml } from '../motion/sanitize.js';
import { buildAgentRelayScene } from './agent-relay/scene.js';
import { ALL_BLOCK_DEFINITIONS, BLOCK_MAP, RETIRED_COMPOSITION_IDS } from './catalog.js';
import { buildEditableScene } from './editable-scene.js';
import {
  MAX_LIST_BLOCKS_LIMIT,
  type BlockBrand,
  type BlockMeta,
  type InstantiateContext,
  type InstantiatedBlock,
  type InstantiateOptions,
  type ListBlocksFilter,
} from './types.js';

const OPTION_OBJECT_KEYS: Record<string, true> = {
  params: true, width: true, height: true, brand: true, frameHtml: true,
};

function cloneParamDef(def: ParamDef): ParamDef {
  return {
    ...def,
    ...(def.options ? { options: [...def.options] } : {}),
  };
}

function cloneBlockMeta(meta: BlockMeta): BlockMeta {
  return {
    ...meta,
    aspects: [...meta.aspects],
    assets: [...meta.assets],
    params: meta.params.map(cloneParamDef),
  };
}

function isSafeCssTokenValue(raw: string | undefined): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 120 &&
    !/[;{}<>\\\r\n\f]|url\s*\(|@import\b/i.test(trimmed)
  );
}

function escapeCssFamily(raw: string): string {
  return raw.replace(/[\\"\r\n\f;{}<>]/g, '').trim();
}

function buildSearchHaystack(meta: BlockMeta): string {
  const paramText = meta.params.map((p) => `${p.key} ${p.label}`).join(' ');
  return `${meta.id} ${meta.id.replace(/-/g, ' ')} ${meta.name} ${meta.family} ${meta.blurb} ${paramText}`.toLowerCase();
}

export function listBlocks(filter?: ListBlocksFilter): BlockMeta[] {
  const rawLimit = filter?.limit;
  if (rawLimit !== undefined && (!Number.isFinite(rawLimit) || rawLimit <= 0)) {
    return [];
  }
  const limit =
    rawLimit === undefined
      ? MAX_LIST_BLOCKS_LIMIT
      : Math.min(MAX_LIST_BLOCKS_LIMIT, Math.floor(rawLimit));

  const familyFilter = filter?.family?.trim();
  const queryTokens = (filter?.query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const out: BlockMeta[] = [];
  for (const entry of ALL_BLOCK_DEFINITIONS) {
    if (familyFilter && entry.meta.family !== familyFilter) continue;
    if (queryTokens.length > 0) {
      const haystack = buildSearchHaystack(entry.meta);
      if (!queryTokens.every((tok) => haystack.includes(tok))) continue;
    }
    out.push(cloneBlockMeta(entry.meta));
    if (out.length >= limit) break;
  }
  return out;
}

export function getBlock(id: string): BlockMeta | undefined {
  const found = BLOCK_MAP.get(id);
  return found ? cloneBlockMeta(found.meta) : undefined;
}

export function getBlockTemplateHtml(id: string): string | undefined {
  return BLOCK_MAP.get(id)?.html;
}

export function getBlockPreviewUrl(id: string): string {
  const entry = BLOCK_MAP.get(id);
  if (!entry || entry.meta.previewPending || Object.hasOwn(RETIRED_COMPOSITION_IDS, id)) {
    return '';
  }
  return `/studio/video/blocks/${id}/preview.png`;
}

function applyBrandToParamDefs(
  defs: readonly ParamDef[],
  brand: BlockBrand | undefined,
): ParamDef[] {
  const cloned = defs.map(cloneParamDef);
  const colors = brand?.colors;
  if (!colors) return cloned;

  const hasAccentParam = cloned.some((d) => d.key === 'accent');
  for (const def of cloned) {
    if (def.type !== 'color') continue;
    let candidate: string | undefined;
    if (def.key === 'accent') {
      candidate = colors.accent ?? colors.primary;
    } else if (def.key === 'bg') {
      candidate = colors.bg ?? colors.background;
    } else if (def.key === 'color') {
      candidate = hasAccentParam
        ? colors.text ?? colors.color ?? colors.primary
        : colors.accent ?? colors.primary ?? colors.color;
    }
    if (isSafeCssTokenValue(candidate)) {
      def.default = candidate.trim();
    }
  }
  return cloned;
}

function buildBrandRootCss(brand: BlockBrand | undefined): string {
  if (!brand) return '';
  const decls: string[] = [];
  const firstFont = brand.fonts?.[0];
  const rawFamily =
    brand.fontFamily ?? (typeof firstFont === 'string' ? firstFont : firstFont?.family);
  if (rawFamily) {
    const cleanFamily = escapeCssFamily(rawFamily);
    if (cleanFamily.length > 0) {
      decls.push(`--brand-font: "${cleanFamily}", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;`);
    }
  }
  if (brand.colors) {
    for (const key of Object.keys(brand.colors).sort()) {
      const val = brand.colors[key];
      if (isSafeCssTokenValue(val)) {
        decls.push(`--brand-${sanitizeTokenSlug(key)}: ${val.trim()};`);
      }
    }
  }
  return decls.length > 0 ? `\n    #root { ${decls.join(' ')} }` : '';
}

function isCompatibleParamValue(def: ParamDef, val: unknown): val is ParamValue {
  if (def.type === 'number') return typeof val === 'number' && Number.isFinite(val);
  if (def.type === 'bool') return typeof val === 'boolean';
  if (typeof val !== 'string') return false;
  if (def.type === 'enum' && def.options && !def.options.includes(val)) return false;
  return true;
}

export function instantiate(
  id: string,
  params?: Readonly<Record<string, ParamValue>>,
  context?: InstantiateContext,
): InstantiatedBlock;
export function instantiate(
  id: string,
  options: InstantiateOptions,
): InstantiatedBlock;
export function instantiate(
  id: string,
  paramsOrOptions?: Readonly<Record<string, ParamValue>> | InstantiateOptions,
  maybeContext?: InstantiateContext,
): InstantiatedBlock {
  const entry = BLOCK_MAP.get(id);
  if (!entry) {
    throw new Error(`Motion block "${id}" was not found.`);
  }

  const declaredKeys = new Set(entry.meta.params.map((p) => p.key));
  let rawParams: Readonly<Record<string, ParamValue>> | undefined;
  let ctx: InstantiateContext = {};

  if (maybeContext !== undefined) {
    rawParams = paramsOrOptions as Readonly<Record<string, ParamValue>> | undefined;
    ctx = maybeContext;
  } else if (paramsOrOptions !== undefined) {
    const keys = Object.keys(paramsOrOptions);
    const looksLikeOptions =
      keys.length > 0 &&
      keys.every((k) => Object.hasOwn(OPTION_OBJECT_KEYS, k)) &&
      ('params' in paramsOrOptions ||
        'brand' in paramsOrOptions ||
        'frameHtml' in paramsOrOptions ||
        ('width' in paramsOrOptions && !declaredKeys.has('width')) ||
        ('height' in paramsOrOptions && !declaredKeys.has('height')));
    if (looksLikeOptions) {
      const opts = paramsOrOptions as InstantiateOptions;
      rawParams = opts.params;
      ctx = opts;
    } else {
      rawParams = paramsOrOptions as Readonly<Record<string, ParamValue>>;
    }
  }

  const width =
    typeof ctx.width === 'number' && Number.isFinite(ctx.width) && ctx.width > 0
      ? Math.round(ctx.width)
      : 1920;
  const height =
    typeof ctx.height === 'number' && Number.isFinite(ctx.height) && ctx.height > 0
      ? Math.round(ctx.height)
      : 1080;
  const aspect = height > width ? '9:16' : width === height ? '1:1' : '16:9';

  const paramDefs = applyBrandToParamDefs(entry.meta.params, ctx.brand);
  const resolvedParams: Record<string, ParamValue> = {};
  for (const def of paramDefs) {
    resolvedParams[def.key] = def.default;
  }
  if (rawParams) {
    for (const def of paramDefs) {
      const candidate = rawParams[def.key];
      if (candidate !== undefined && isCompatibleParamValue(def, candidate)) {
        resolvedParams[def.key] = candidate;
      }
    }
  }

  let html = entry.html;
  const brandCss = buildBrandRootCss(ctx.brand);
  if (brandCss) {
    html = html.replace('<style>', () => `<style>${brandCss}`);
  }
  const initJson = escapeSingleQuotedAttr(canonicalJson(resolvedParams));
  html = html.replace(
    '<div id="stage" class="stage" data-aspect="16:9">',
    () =>
      `<div id="stage" class="stage" data-aspect="${aspect}" data-design-size="${width}x${height}" data-init-params='${initJson}'>`,
  );

  if (id === 'ui-demo' && ctx.frameHtml && ctx.frameHtml.trim().length > 0 && !/<script\b/i.test(ctx.frameHtml)) {
    const cleanFrameHtml = ctx.frameHtml;
    const probe = `<template><div id="root" data-composition-id="$ID">${cleanFrameHtml}</div><script>window.__timelines["$ID"] = gsap.timeline({ paused: true });</script></template>`;
    if (sanitizeMotionHtml(probe).ok) {
      html = html.replace(
        '<div id="screen-markup" class="screen-markup"></div>',
        () => `<div id="screen-markup" class="screen-markup">${cleanFrameHtml}</div>`,
      );
    }
  }

  const scene = id === 'agent-relay' ? buildAgentRelayScene(resolvedParams)
    : id === 'editable-scene' ? buildEditableScene(width, height) : undefined;
  return { html, paramDefs, params: resolvedParams, ...(scene && { scene }) };
}
