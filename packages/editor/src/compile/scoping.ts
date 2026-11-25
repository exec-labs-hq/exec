/**
 * Licensed under the Apache License, Version 2.0 (the "License");
 * adapted from @hyperframes/core@0.9.46:
 * - packages/core/src/compiler/htmlDocument.ts (`escapeInlineScriptSource`)
 * - packages/core/src/compiler/compositionScoping.ts (`jsonScriptLiteral`, `scopeCssToComposition`, `buildVariablesByCompScript`)
 * - packages/core/src/compiler/svgIdNamespacing.ts (`URL_HASH_REF_RE`, id namespacing)
 * - packages/core/src/compiler/inlineSubCompositions.ts (in-memory motion fragment inlining)
 */

import { canonicalJson } from '../model/plan.js';
import type { MotionClip, ParamValue, SourceRef } from '../model/types.js';
import { scanMotionHtml, type ScannedBlock } from '../motion/html-scan.js';
import { escapeHtmlAttr, escapeSingleQuotedAttr } from './brand.js';
import { renderEditableScene } from './render-scene.js';
import { rewriteJsSelectors } from './motion-script.js';
import { escapeCssAttributeValue, escapeCssIdentifier, replaceSelectorIdTokens } from './selector-id-tokens.js';

const URL_HASH_REF_RE = /(url\(\s*)(["']?)#([^"')\s]+)\2(\s*\))/gi;
const SAFE_CSS_VAR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

export function jsonScriptLiteral(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export function escapeInlineScriptSource(source: string): string {
  return source.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '\\x3C!--');
}

export function buildVariablesByCompScript(variablesByComp: Record<string, Record<string, ParamValue>>): string | null {
  const keys = Object.keys(variablesByComp).sort();
  if (keys.length === 0) return null;
  const sorted: Record<string, Record<string, ParamValue>> = {};
  for (const key of keys) sorted[key] = variablesByComp[key]!;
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
  const leading = /^\s*/.exec(withIds)?.[0] ?? '';
  const trailing = /\s*$/.exec(withIds)?.[0] ?? '';
  if (/^(html|body|:root|#root)$/i.test(trimmed)) return `${leading}${scope}${trailing}`;
  const withRootHost = replaceSelectorIdTokens(withIds, ['root'], () => scope);
  if (withRootHost !== withIds) return withRootHost;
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
    const scoped = parts.map((s) => scopeSingleSelector(s, scope, idMap)).join(',');
    return `${scoped}{${body}}`;
  });
}

function substituteFragmentTokens(rawHtml: string, compId: string, width: number, height: number): string {
  return rawHtml
    .replace(/\$ID(?![A-Za-z0-9_])/g, compId)
    .replace(/\$W(?![A-Za-z0-9_])/g, String(width))
    .replace(/\$H(?![A-Za-z0-9_])/g, String(height));
}

function isAllowedHoistedScript(block: ScannedBlock, hasForeignContainer: boolean): boolean {
  if (!block.closed || block.inSvg || hasForeignContainer) return false;
  for (const attr of block.attrs) {
    if (attr.name === 'src') return false;
    if (attr.name === 'type') {
      const mime = attr.value.trim().toLowerCase();
      if (mime && mime !== 'text/javascript' && mime !== 'application/javascript') return false;
    }
  }
  return true;
}

function rewriteFragmentMarkupAndCollectIds(
  rawHtml: string,
  compId: string,
  width: number,
  height: number,
): { bodyHtml: string; declaredCompId: string | null; styles: string[]; scripts: string[]; idMap: Map<string, string> } {
  const substituted = substituteFragmentTokens(rawHtml, compId, width, height);
  const scanned = scanMotionHtml(substituted);
  const hasForeignContainer = scanned.tags.some((t) => t.name === 'math' || t.name === 'foreignobject');
  const styles = scanned.styles.filter((s) => s.closed && s.content.trim()).map((s) => s.content.trim());
  const scripts = scanned.scripts
    .filter((s) => isAllowedHoistedScript(s, hasForeignContainer) && s.content.trim())
    .map((s) => s.content.trim());
  const blockSpans = [...scanned.styles, ...scanned.scripts].sort((a, b) => a.start - b.start);
  let cursor = 0;
  let withoutBlocks = '';
  for (const sp of blockSpans) {
    if (sp.start > cursor) withoutBlocks += substituted.slice(cursor, sp.start);
    cursor = Math.max(cursor, sp.end);
  }
  withoutBlocks += substituted.slice(cursor);
  let stripped = withoutBlocks.replace(/<!--[\s\S]*?-->/g, '').replace(/<!--[\s\S]*$/g, '');
  const tplMatch = /^\s*<template\b[^>]*>([\s\S]*?)<\/template>\s*$/i.exec(stripped);
  if (tplMatch) stripped = tplMatch[1] ?? '';
  stripped = stripped
    .replace(/<(?:script|style)\b[\s\S]*?(?:<\/(?:script|style)\b[^>]*>|$)/gi, '')
    .replace(/<\/?(?:script|style)\b[^>]*>/gi, '')
    .replace(/<(\/?script)/gi, '&lt;$1');

  let declaredCompId: string | null = null;
  const outerCompMatch = /^\s*<div\b([^>]*\bdata-composition-id\s*=\s*(?:"([^"]+)"|'([^']+)'))[^>]*>([\s\S]*)<\/div>\s*$/i.exec(stripped);
  if (outerCompMatch) {
    declaredCompId = (outerCompMatch[2] ?? outerCompMatch[3] ?? '').trim() || null;
    stripped = outerCompMatch[4] ?? '';
  } else {
    const outerRootMatch = /^\s*<div\b[^>]*\bid\s*=\s*(?:"root"|'root')[^>]*>([\s\S]*)<\/div>\s*$/i.exec(stripped);
    if (outerRootMatch) stripped = outerRootMatch[1] ?? '';
  }

  const idMap = new Map<string, string>();
  for (const match of stripped.matchAll(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
    const id = match[1] ?? match[2];
    if (id && !idMap.has(id)) idMap.set(id, `${compId}--${id}`);
  }

  let bodyHtml = stripped.replace(/\bid\s*=\s*("([^"]+)"|'([^']+)')/g, (full, _q, dId?: string, sId?: string) => {
    const mapped = idMap.get(dId ?? sId ?? '');
    return mapped ? `id="${escapeHtmlAttr(mapped)}"` : full;
  });
  if (idMap.size > 0) {
    bodyHtml = bodyHtml
      .replace(/\b(href|xlink:href)\s*=\s*("#([^"]+)"|'#([^']+)')/g, (full, attr: string, _v, dId?: string, sId?: string) => {
        const mapped = idMap.get(dId ?? sId ?? '');
        return mapped ? `${attr}="#${escapeHtmlAttr(mapped)}"` : full;
      })
      .replace(/\b(for|aria-labelledby|aria-describedby)\s*=\s*("([^"]+)"|'([^']+)')/g, (_full, attr: string, _v, dVal?: string, sVal?: string) => {
        const tokens = (dVal ?? sVal ?? '').split(/\s+/).map((tok) => idMap.get(tok) ?? tok);
        return `${attr}="${escapeHtmlAttr(tokens.join(' '))}"`;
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
  let rewritten = rewriteJsSelectors(script, compId, idMap);
  if (declaredCompId && declaredCompId !== compId) {
    const escapedDecl = declaredCompId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rewritten = rewritten.replace(
      new RegExp(`(__timelines\\s*\\[\\s*)(["'])${escapedDecl}\\2(\\s*\\])`, 'g'),
      `$1"${compId}"$3`,
    );
  }
  const lit = jsonScriptLiteral(compId);
  return `/*__exec_motion:${compId}__*/(function() {\n      window.__execActiveComp = ${lit};\n      var __execScope = (window.ExecKit && typeof window.ExecKit._scope === "function") ? window.ExecKit._scope(${lit}) : null;\n      var document = __execScope && __execScope.document ? __execScope.document : window.document;\n      var gsap = __execScope && __execScope.gsap ? __execScope.gsap : window.gsap;\n      var __hyperframes = Object.assign({}, window.__hyperframes || {}, { getVariables: function() { var m = window.__hfVariablesByComp; return (m && m[${lit}]) ? Object.assign({}, m[${lit}]) : {}; } });\n      ${escapeInlineScriptSource(rewritten)}\n      if (window.ExecKit && typeof window.ExecKit._flush === "function") { window.ExecKit._flush(${lit}); }\n      window.__execActiveComp = null;\n    })();/*__exec_motion_end__*/`;
}

function buildInlineParamCssVars(variables: Record<string, ParamValue>): string {
  const parts: string[] = [];
  for (const key of Object.keys(variables).sort()) {
    if (!SAFE_CSS_VAR_KEY_RE.test(key)) continue;
    const raw = String(variables[key]);
    if (raw.length > 160 || /[;{}<>\\\r\n]|url\s*\(/i.test(raw)) continue;
    parts.push(`--p-${key}:${raw}`);
  }
  return parts.length > 0 ? ` style="${escapeHtmlAttr(parts.join(';'))}"` : '';
}

export function resolveMotionVariables(
  clip: MotionClip,
  resolveMedia?: (source: SourceRef, use: 'media' | 'proxy' | 'poster') => string,
): Record<string, ParamValue> {
  const merged: Record<string, ParamValue> = {};
  for (const def of clip.paramDefs) merged[def.key] = def.default;
  for (const key of Object.keys(clip.params).sort()) merged[key] = clip.params[key]!;
  if (resolveMedia) {
    for (const key of Object.keys(clip.assets).sort()) {
      const asset = clip.assets[key]!;
      if (!asset.hash || asset.ext.toLowerCase() === 'html') continue;
      const url = resolveMedia(asset, 'media');
      if (url) merged[key] = url;
    }
  }
  return merged;
}

export interface RenderedMotionClip {
  html: string; scopedCss: string[]; scripts: string[]; compId: string; variables: Record<string, ParamValue>;
}

export function renderMotionClip(params: {
  clip: MotionClip; startSec: number; durSec: number; mediaStartSec: number; trackIndex: number;
  width: number; height: number; sceneDurationSec?: number; fragmentHtml?: string;
  resolveMedia?: (source: SourceRef, use: 'media' | 'proxy' | 'poster') => string;
}): RenderedMotionClip {
  const { clip, startSec, durSec, mediaStartSec, trackIndex, width, height, fragmentHtml, resolveMedia } = params;
  const compId = `m_${clip.id}`;
  const variables = resolveMotionVariables(clip, resolveMedia);
  const hasVars = Object.keys(variables).length > 0;
  const varAttr = hasVars ? ` data-variable-values='${escapeSingleQuotedAttr(canonicalJson(variables))}'` : '';
  const mediaStartAttr = mediaStartSec > 0 ? ` data-media-start="${mediaStartSec}"` : '';

  if (fragmentHtml && fragmentHtml.trim().length > 0) {
    const cssVarAttr = buildInlineParamCssVars(variables);
    const sceneDuration = params.sceneDurationSec ?? durSec;
    const sceneAttr = clip.scene ? ` data-scene-duration="${sceneDuration}"` : '';
    const openTag = `    <div id="${compId}" class="clip motion-host" data-composition-id="${compId}" data-start="${startSec}" data-duration="${durSec}"${mediaStartAttr} data-track-index="${trackIndex}" data-width="${width}" data-height="${height}"${varAttr}${cssVarAttr}${sceneAttr}>`;
    const parsed = rewriteFragmentMarkupAndCollectIds(fragmentHtml, compId, width, height);
    const scopedCss = parsed.styles.map((css) => scopeCssToComposition(css, compId, parsed.idMap));
    const scripts =
      parsed.scripts.length > 0
        ? parsed.scripts.map((s) => rewriteMotionScript(s, compId, parsed.declaredCompId, parsed.idMap))
        : [`/*__exec_motion:${compId}__*/(function() {\n      var mtl = gsap.timeline({ paused: true });\n      mtl.to({}, { duration: ${durSec} }, 0);\n      window.__timelines[${jsonScriptLiteral(compId)}] = mtl;\n    })();/*__exec_motion_end__*/`];
    const scene = clip.scene && renderEditableScene({ scene: clip.scene, compId, idMap: parsed.idMap, width, height, duration: sceneDuration, resolveMedia });
    if (scene) scripts.push(scene.script);
    const inner = parsed.bodyHtml ? `\n      ${parsed.bodyHtml}\n    ` : '';
    return { html: `${openTag}${inner}${scene?.markup ?? ''}</div>`, scopedCss, scripts, compId, variables };
  }

  const openTag = `    <div id="${compId}" class="clip motion-host" data-composition-id="${compId}" data-start="${startSec}" data-duration="${durSec}"${mediaStartAttr} data-track-index="${trackIndex}" data-width="${width}" data-height="${height}"${varAttr}>`;
  const blockAttr = clip.blockId ? ` data-motion-block="${escapeHtmlAttr(clip.blockId)}"` : '';
  const placeholder = `      <div id="${compId}_placeholder" class="motion-placeholder" data-motion-source="${escapeHtmlAttr(clip.source.hash)}"${blockAttr}></div>`;
  const script = `(function() {\n      var mtl = gsap.timeline({ paused: true });\n      mtl.to({}, { duration: ${durSec} }, 0);\n      window.__timelines[${jsonScriptLiteral(compId)}] = mtl;\n    })();`;
  return { html: `${openTag}\n${placeholder}\n    </div>`, scopedCss: [], scripts: [script], compId, variables };
}
