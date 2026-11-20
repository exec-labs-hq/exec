/**
 * Licensed under the Apache License, Version 2.0 (the "License");
 * adapted from @hyperframes/core@0.9.46:
 * - packages/core/src/compiler/htmlDocument.ts (`escapeInlineScriptSource`)
 * - packages/core/src/compiler/compositionScoping.ts (`jsonScriptLiteral`, `scopeCssToComposition`, `buildVariablesByCompScript`)
 * - packages/core/src/compiler/svgIdNamespacing.ts (`URL_HASH_REF_RE`, id namespacing)
 * - packages/core/src/compiler/inlineSubCompositions.ts (in-memory motion fragment inlining)
 */

import { canonicalJson } from '../model/plan.js';
import type { MotionClip, ParamValue } from '../model/types.js';
import { escapeHtmlAttr, escapeSingleQuotedAttr } from './brand.js';
import {
  escapeCssAttributeValue,
  escapeCssIdentifier,
  replaceSelectorIdTokens,
} from './selector-id-tokens.js';

const URL_HASH_REF_RE = /(url\(\s*)(["']?)#([^"')\s]+)\2(\s*\))/gi;

export function jsonScriptLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export function escapeInlineScriptSource(source: string): string {
  return source
    .replace(/<\/(script)/gi, '<\\/$1')
    .replace(/<!--/g, '\\x3C!--');
}

export function buildVariablesByCompScript(
  variablesByComp: Record<string, Record<string, ParamValue>>,
): string | null {
  const keys = Object.keys(variablesByComp).sort();
  if (keys.length === 0) return null;
  const sorted: Record<string, Record<string, ParamValue>> = {};
  for (const key of keys) {
    sorted[key] = variablesByComp[key]!;
  }
  return `window.__hfVariablesByComp = Object.assign({}, window.__hfVariablesByComp || {}, ${canonicalJson(sorted).replace(/</g, '\\u003c')});`;
}

function splitTopLevelCommas(selectorList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(selectorList.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selectorList.slice(start));
  return parts;
}

function scopeSingleSelector(selector: string, scope: string, idMap: ReadonlyMap<string, string>): string {
  const withIds =
    idMap.size > 0
      ? replaceSelectorIdTokens(selector, [...idMap.keys()], (id) => `#${escapeCssIdentifier(idMap.get(id) ?? id)}`)
      : selector;
  const trimmed = withIds.trim();
  if (!trimmed || trimmed === '*') return withIds;
  if (/^(html|body|:root)$/i.test(trimmed)) return scope;
  const leading = /^\s*/.exec(withIds)?.[0] ?? '';
  const trailing = /\s*$/.exec(withIds)?.[0] ?? '';
  return `${leading}${scope} ${trimmed}${trailing}`;
}

export function scopeCssToComposition(
  css: string,
  compositionId: string,
  idMap: ReadonlyMap<string, string> = new Map(),
): string {
  const trimmedId = compositionId.trim();
  if (!css.trim() || !trimmedId) return css;
  const scope = `[data-composition-id="${escapeCssAttributeValue(trimmedId)}"]`;
  const withRefs =
    idMap.size > 0
      ? css.replace(URL_HASH_REF_RE, (full, pre: string, q: string, id: string, post: string) => {
          const mapped = idMap.get(id);
          return mapped ? `${pre}${q}#${mapped}${q}${post}` : full;
        })
      : css;

  return withRefs.replace(/([^{}@]+)\{([^{}]*)\}/g, (full, rawSel: string, body: string) => {
    const selTrim = rawSel.trim();
    const parts = splitTopLevelCommas(rawSel);
    if (!selTrim || parts.every((s) => /^(?:from|to|\d+(?:\.\d+)?%)$/i.test(s.trim()))) return full;
    const scoped = parts
      .map((s) => scopeSingleSelector(s, scope, idMap))
      .join(',');
    return `${scoped}{${body}}`;
  });
}

function rewriteFragmentMarkupAndCollectIds(
  rawHtml: string,
  compId: string,
): { bodyHtml: string; declaredCompId: string | null; styles: string[]; scripts: string[]; idMap: Map<string, string> } {
  const styles: string[] = [];
  const scripts: string[] = [];
  let stripped = rawHtml.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
    if (css.trim()) styles.push(css.trim());
    return '';
  });
  stripped = stripped.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_m, js: string) => {
    if (js.trim()) scripts.push(js.trim());
    return '';
  });

  let declaredCompId: string | null = null;
  const outerMatch = /^\s*<div\b([^>]*\bdata-composition-id\s*=\s*(?:"([^"]+)"|'([^']+)'))[^>]*>([\s\S]*)<\/div>\s*$/i.exec(
    stripped,
  );
  if (outerMatch) {
    declaredCompId = (outerMatch[2] ?? outerMatch[3] ?? '').trim() || null;
    stripped = outerMatch[4] ?? '';
  }

  const idMap = new Map<string, string>();
  for (const match of stripped.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
    const id = match[1] ?? match[2];
    if (id && !idMap.has(id)) {
      idMap.set(id, `${compId}--${id}`);
    }
  }

  let bodyHtml = stripped.replace(/\bid\s*=\s*("([^"]+)"|'([^']+)')/g, (full, _q, dId?: string, sId?: string) => {
    const id = dId ?? sId ?? '';
    const mapped = idMap.get(id);
    return mapped ? `id="${escapeHtmlAttr(mapped)}"` : full;
  });
  if (idMap.size > 0) {
    bodyHtml = bodyHtml
      .replace(/\b(href|xlink:href)\s*=\s*("#([^"]+)"|'#([^']+)')/g, (full, attr: string, _v, dId?: string, sId?: string) => {
        const mapped = idMap.get(dId ?? sId ?? '');
        return mapped ? `${attr}="#${escapeHtmlAttr(mapped)}"` : full;
      })
      .replace(URL_HASH_REF_RE, (full, pre: string, q: string, id: string, post: string) => {
        const mapped = idMap.get(id);
        return mapped ? `${pre}${q}#${mapped}${q}${post}` : full;
      });
  }
  return { bodyHtml: bodyHtml.trim(), declaredCompId, styles, scripts, idMap };
}

function rewriteMotionScript(
  script: string,
  compId: string,
  declaredCompId: string | null,
  idMap: ReadonlyMap<string, string>,
): string {
  let rewritten = script;
  for (const [origId, mappedId] of idMap) {
    const escapedOrig = origId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rewritten = rewritten.replace(new RegExp(`(["'])#${escapedOrig}\\1`, 'g'), `$1#${mappedId}$1`);
  }
  if (declaredCompId && declaredCompId !== compId) {
    const escapedDecl = declaredCompId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rewritten = rewritten.replace(
      new RegExp(`(__timelines\\s*\\[\\s*)(["'])${escapedDecl}\\2(\\s*\\])`, 'g'),
      `$1"${compId}"$3`,
    );
  }
  return `(function() {\n      var __hyperframes = Object.assign({}, window.__hyperframes || {}, { getVariables: function() { var m = window.__hfVariablesByComp; return (m && m[${jsonScriptLiteral(compId)}]) ? Object.assign({}, m[${jsonScriptLiteral(compId)}]) : {}; } });\n      ${escapeInlineScriptSource(rewritten)}\n    })();`;
}

export function resolveMotionVariables(clip: MotionClip): Record<string, ParamValue> {
  const merged: Record<string, ParamValue> = {};
  for (const def of clip.paramDefs) {
    merged[def.key] = def.default;
  }
  for (const key of Object.keys(clip.params).sort()) {
    merged[key] = clip.params[key]!;
  }
  return merged;
}

export interface RenderedMotionClip {
  html: string;
  scopedCss: string[];
  scripts: string[];
  compId: string;
  variables: Record<string, ParamValue>;
}

export function renderMotionClip(params: {
  clip: MotionClip;
  startSec: number;
  durSec: number;
  mediaStartSec: number;
  trackIndex: number;
  width: number;
  height: number;
  fragmentHtml?: string;
}): RenderedMotionClip {
  const { clip, startSec, durSec, mediaStartSec, trackIndex, width, height, fragmentHtml } = params;
  const compId = `m_${clip.id}`;
  const variables = resolveMotionVariables(clip);
  const hasVars = Object.keys(variables).length > 0;
  const varAttr = hasVars ? ` data-variable-values='${escapeSingleQuotedAttr(canonicalJson(variables))}'` : '';
  const mediaStartAttr = mediaStartSec > 0 ? ` data-media-start="${mediaStartSec}"` : '';
  const openTag = `    <div id="${compId}" class="clip motion-host" data-composition-id="${compId}" data-start="${startSec}" data-duration="${durSec}"${mediaStartAttr} data-track-index="${trackIndex}" data-width="${width}" data-height="${height}"${varAttr}>`;

  if (fragmentHtml && fragmentHtml.trim().length > 0) {
    const parsed = rewriteFragmentMarkupAndCollectIds(fragmentHtml, compId);
    const scopedCss = parsed.styles.map((css) => scopeCssToComposition(css, compId, parsed.idMap));
    const scripts =
      parsed.scripts.length > 0
        ? parsed.scripts.map((s) => rewriteMotionScript(s, compId, parsed.declaredCompId, parsed.idMap))
        : [`(function() {\n      var mtl = gsap.timeline({ paused: true });\n      mtl.to({}, { duration: ${durSec} }, 0);\n      window.__timelines[${jsonScriptLiteral(compId)}] = mtl;\n    })();`];
    const inner = parsed.bodyHtml ? `\n      ${parsed.bodyHtml}\n    ` : '';
    return { html: `${openTag}${inner}</div>`, scopedCss, scripts, compId, variables };
  }

  const blockAttr = clip.blockId ? ` data-motion-block="${escapeHtmlAttr(clip.blockId)}"` : '';
  const placeholder = `      <div id="${compId}_placeholder" class="motion-placeholder" data-motion-source="${escapeHtmlAttr(clip.source.hash)}"${blockAttr}></div>`;
  const script = `(function() {\n      var mtl = gsap.timeline({ paused: true });\n      mtl.to({}, { duration: ${durSec} }, 0);\n      window.__timelines[${jsonScriptLiteral(compId)}] = mtl;\n    })();`;
  return {
    html: `${openTag}\n${placeholder}\n    </div>`,
    scopedCss: [],
    scripts: [script],
    compId,
    variables,
  };
}
