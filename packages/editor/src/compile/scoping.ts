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
import { RESERVED_PARAM_KEYS } from '../motion/import-hyperframes-helpers.js';
import { escapeHtmlAttr, escapeSingleQuotedAttr } from './brand.js';
import { scopeCssToComposition, URL_HASH_REF_RE } from './css-scoping.js';
import { aliasFontFamiliesInMarkup, aliasManagedFonts } from './font-alias.js';
import { rewriteJsSelectors } from './motion-script.js';
import { renderEditableScene } from './render-scene.js';

export { scopeCssToComposition };

const SAFE_CSS_VAR_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const DISALLOWED_COMPILED_TAGS: Readonly<Record<string, true>> = {
  script: true, style: true, iframe: true, frame: true, frameset: true,
  object: true, embed: true, applet: true, base: true, form: true,
  portal: true, meta: true, link: true, noscript: true, foreignobject: true, math: true,
};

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

function assertSafeCompiledMarkup(html: string): string {
  const check = scanMotionHtml(html);
  if (
    check.unclosedCommentLine !== null ||
    check.scripts.length > 0 ||
    check.styles.length > 0 ||
    check.tags.some(
      (t) =>
        Object.hasOwn(DISALLOWED_COMPILED_TAGS, t.name) ||
        t.attrs.some(
          (a) =>
            a.name.startsWith('on') ||
            a.name === 'srcdoc' ||
            (a.name === 'id' && a.value.trim() === 'exec-timeline-spec'),
        ),
    )
  ) {
    return '';
  }
  return html;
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

  // Splice out styles, scripts, AND parsed top-level HTML comments using exact scanner byte offsets.
  const blockSpans = [...scanned.styles, ...scanned.scripts, ...scanned.comments].sort((a, b) => a.start - b.start);
  let cursor = 0;
  let stripped = '';
  for (const sp of blockSpans) {
    if (sp.start > cursor) stripped += substituted.slice(cursor, sp.start);
    cursor = Math.max(cursor, sp.end);
  }
  stripped += substituted.slice(cursor);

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

  const innerScanned = scanMotionHtml(stripped);
  const idMap = new Map<string, string>();
  for (const tag of innerScanned.tags) {
    for (const attr of tag.attrs) {
      if (attr.name === 'id') {
        const id = attr.value.trim();
        if (id && !idMap.has(id)) idMap.set(id, `${compId}--${id}`);
      }
    }
  }
  if (!idMap.has('exec-timeline-spec')) {
    idMap.set('exec-timeline-spec', `${compId}--exec-timeline-spec`);
  }

  let bodyHtml = stripped.replace(/<[A-Za-z][^>]*>/g, (tag) =>
    tag.replace(
      /\bid\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi,
      (full, dId?: string, sId?: string, uId?: string) => {
        const rawId = (dId ?? sId ?? uId ?? '').trim();
        const mapped = idMap.get(rawId);
        return mapped ? `id="${escapeHtmlAttr(mapped)}"` : full;
      },
    ),
  );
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
  return {
    bodyHtml: assertSafeCompiledMarkup(bodyHtml.trim()),
    declaredCompId,
    styles,
    scripts,
    idMap,
  };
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
  return `/*__exec_motion:${compId}__*/(function(__rootWin) {\n      __rootWin.__execActiveComp = ${lit};\n      var __execScope = (__rootWin.ExecKit && typeof __rootWin.ExecKit._scope === "function") ? __rootWin.ExecKit._scope(${lit}) : null;\n      var window = __execScope && __execScope.window ? __execScope.window : __rootWin;\n      var document = __execScope && __execScope.document ? __execScope.document : __rootWin.document;\n      var gsap = __execScope && __execScope.gsap ? __execScope.gsap : __rootWin.gsap;\n      var __getCompVars = function() { var m = __rootWin.__hfVariablesByComp; var c = __rootWin.__execActiveComp || ${lit}; return (m && m[c]) ? Object.assign({}, m[c]) : {}; };\n      __rootWin.__hyperframes = Object.assign({}, __rootWin.__hyperframes || {}, { getVariables: __getCompVars });\n      var __hyperframes = __execScope && __execScope.__hyperframes ? __execScope.__hyperframes : Object.assign({}, __rootWin.__hyperframes, { getVariables: function() { var m = __rootWin.__hfVariablesByComp; return (m && m[${lit}]) ? Object.assign({}, m[${lit}]) : {}; } });\n      ${escapeInlineScriptSource(rewritten)}\n      if (__rootWin.ExecKit && typeof __rootWin.ExecKit._flush === "function") { __rootWin.ExecKit._flush(${lit}); }\n      __rootWin.__execActiveComp = null;\n    })(window);/*__exec_motion_end__*/`;
}

function buildInlineParamCssVars(variables: Record<string, ParamValue>): string {
  const parts: string[] = [];
  for (const key of Object.keys(variables).sort()) {
    if (!SAFE_CSS_VAR_KEY_RE.test(key) || Object.hasOwn(RESERVED_PARAM_KEYS, key)) continue;
    const raw = String(variables[key]);
    if (raw.length > 160 || /[;{}<>\\\r\n]|url\s*\(/i.test(raw)) continue;
    parts.push(`--p-${key}:${raw}`, `--${key}:${raw}`);
  }
  return parts.length > 0 ? ` style="${escapeHtmlAttr(parts.join(';'))}"` : '';
}

export function resolveMotionVariables(
  clip: MotionClip,
  resolveMedia?: (source: SourceRef, use: 'media' | 'proxy' | 'poster') => string,
): Record<string, ParamValue> {
  const merged: Record<string, ParamValue> = Object.create(null) as Record<string, ParamValue>;
  for (const def of clip.paramDefs) {
    if (!Object.hasOwn(RESERVED_PARAM_KEYS, def.key)) merged[def.key] = def.default;
  }
  for (const key of Object.keys(clip.params).sort()) {
    if (!Object.hasOwn(RESERVED_PARAM_KEYS, key)) merged[key] = clip.params[key]!;
  }
  if (resolveMedia) {
    for (const key of Object.keys(clip.assets).sort()) {
      if (Object.hasOwn(RESERVED_PARAM_KEYS, key)) continue;
      const asset = clip.assets[key]!;
      const ext = asset.ext.toLowerCase();
      if (!asset.hash || ext === 'html' || ext === 'woff2') continue;
      const url = resolveMedia(asset, 'media');
      if (url) merged[key] = url;
    }
  }
  return { ...merged };
}

function resolveManagedFontCss(
  css: string,
  clip: MotionClip,
  resolveMedia?: (source: SourceRef, use: 'media' | 'proxy' | 'poster') => string,
): string {
  if (!resolveMedia) return css;
  return css.replace(
    /url\(\s*(["']?)(?:__EXEC_ASSET_([A-Za-z0-9_-]+)__|__EXEC_IMPORT_FONT_(\d+)__)\1\s*\)/g,
    (full, _q: string, assetKey?: string, legacyIdx?: string) => {
      const key = assetKey ?? (legacyIdx !== undefined ? `__font_${legacyIdx}` : '');
      const asset = key ? clip.assets[key] : undefined;
      if (!asset) return full;
      const url = resolveMedia(asset, 'media');
      return url ? `url("${url.replace(/"/g, '\\"')}")` : full;
    },
  );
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
  const mediaStartAttr = mediaStartSec > 0 ? ` data-playback-start="${mediaStartSec}" data-media-start="${mediaStartSec}"` : '';

  if (fragmentHtml && fragmentHtml.trim().length > 0) {
    const cssVarAttr = buildInlineParamCssVars(variables);
    const sceneDuration = params.sceneDurationSec ?? durSec;
    const sceneAttr = clip.scene ? ` data-scene-duration="${sceneDuration}"` : '';
    const openTag = `    <div id="${compId}" class="clip motion-host" data-composition-id="${compId}" data-start="${startSec}" data-duration="${durSec}"${mediaStartAttr} data-track-index="${trackIndex}" data-width="${width}" data-height="${height}"${varAttr}${cssVarAttr}${sceneAttr}>`;
    const parsed = rewriteFragmentMarkupAndCollectIds(fragmentHtml, compId, width, height);
    const resolveFontUrl = resolveMedia
      ? (hash: string) => resolveMedia({ hash, ext: 'woff2' }, 'media') || `assets/${hash}.woff2`
      : undefined;
    const fontAliased = aliasManagedFonts(parsed.styles, compId);
    parsed.bodyHtml = aliasFontFamiliesInMarkup(parsed.bodyHtml, fontAliased.aliases);
    const scopedCss = fontAliased.styles.map((css) =>
      scopeCssToComposition(resolveManagedFontCss(css, clip, resolveMedia), compId, parsed.idMap, resolveFontUrl),
    );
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
