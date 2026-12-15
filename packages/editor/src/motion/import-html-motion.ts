import { parseHTML } from 'linkedom';
import { fontAliasProblems } from '../compile/font-alias.js';
import { escapeCssIdentifier } from '../compile/selector-id-tokens.js';
import type { MotionBeat, ParamDef } from '../model/types.js';
import { validateMotionControls, type UnboundMotionVariable } from './import-html-motion-controls.js';
import { isGsapScriptSrc } from './import-html-motion-entry.js';
import {
  type DomLikeDocument, type DomLikeElement, escapeAttrValue, isSafeParamKey,
  MotionImportError, normalizeMotionLocalPath, replaceCssUrlsOutsideComments,
  sanitizeDisplayName, serializeSafeChildNodes, stripCssComments, type MotionImportReason,
} from './import-html-motion-helpers.js';
import { mergeMotionVariables, type MotionVariableOptions } from './import-html-motion-vars.js';
import { humanizeParamLabel } from './params.js';
import { validatePreviewMotionScript } from './preview-script-validator.js';

export interface HtmlMotionImport {
  html: string; compositionId: string; title: string;
  width: number; height: number; fps: number; durationSeconds: number;
  paramDefs: ParamDef[]; unboundVariables: UnboundMotionVariable[];
  assets: Record<string, string>; fonts: Record<string, string>;
  beats: MotionBeat[];
}

export interface ConvertHtmlMotionOptions extends MotionVariableOptions {
  readonly validatePreviewSyntax?: boolean;
  readonly managedFonts?: boolean;
  readonly allowTimedBeats?: boolean;
  readonly fallbackCanvas?: { readonly width?: number; readonly height?: number; readonly fps?: number; readonly durationSeconds?: number };
}

const MAX_PARAM_DEFS = 64;
const COMPOSITION_ID_RE = /^[A-Za-z0-9][\w.-]{0,127}$/;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp)$/i;
const PAUSED_TIMELINE_RE = /\bgsap\s*\.\s*timeline\s*\(\s*\{[^}]*\bpaused\s*:\s*true\b/;
const FORBIDDEN_TAGS = ['video', 'audio', 'source', 'track', 'iframe', 'object', 'embed', 'link', 'base', 'form', 'canvas'];

function fail(message: string, reason: MotionImportReason = 'invalid'): never {
  throw new MotionImportError(reason, `Motion import: ${message}`);
}

function positiveNumber(raw: string | null, name: string, fallback?: number): number {
  if (raw === null || raw.trim() === '') return fallback !== undefined ? fallback : fail(`root needs ${name}.`);
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) fail(`${name}="${raw}" must be a positive number.`);
  return value;
}

function positiveInt(raw: string | null, name: string, fallback?: number): number {
  const value = positiveNumber(raw, name, fallback);
  if (!Number.isInteger(value)) fail(`${name}="${raw}" must be a whole number.`);
  return value;
}

function stripCssStrings(css: string): string {
  let out = '';
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i]!;
    if (ch !== '"' && ch !== "'") { out += ch; continue; }
    let j = i + 1;
    while (j < css.length && css[j] !== ch) j += css[j] === '\\' ? 2 : 1;
    if (j < css.length) { out += '""'; i = j; } else { out += css.slice(i); break; }
  }
  return out;
}

export function convertHtmlMotionCss(css: string, where: string, fonts?: Record<string, string>, managedFonts = true): string {
  const withoutStrings = stripCssStrings(stripCssComments(css));
  if (/@import\b/i.test(withoutStrings)) fail(`${where} uses @import; include styles inline.`, 'unsupported');
  if (/@(?:charset|namespace|layer)\b/i.test(withoutStrings)) fail(`${where} uses unsupported CSS at-rules.`, 'unsupported');
  return replaceCssUrlsOutsideComments(css, (match, _quote: string, url: string) => {
    const target = url.trim();
    if (target.startsWith('#') || /^data:(?:image\/(?:png|jpeg|gif|webp|avif)|font\/woff2);/i.test(target)) return match;
    let path: string;
    try {
      path = normalizeMotionLocalPath(target, `${where} url()`, 'Motion import');
    } catch (err) {
      if (err instanceof MotionImportError && err.reason === 'unsupported') {
        return fail(`${where} references an unsupported CSS asset. Use a local WOFF2 font or inline image.`, 'unsupported');
      }
      throw err;
    }
    if (fonts && /\.woff2$/i.test(path)) {
      const existing = Object.keys(fonts).find((k) => fonts[k] === path);
      if (managedFonts) {
        const key = existing ?? `__font_${Object.keys(fonts).length}`;
        fonts[key] = path;
        return `url("__EXEC_ASSET_${key}__")`;
      }
      const marker = existing ?? `__EXEC_IMPORT_FONT_${Object.keys(fonts).length}__`;
      fonts[marker] = path;
      return `url("${marker}")`;
    }
    return fail(`${where} references an unsupported CSS asset. Use a local WOFF2 font or inline image.`, 'unsupported');
  });
}

function checkAttributes(el: DomLikeElement, inlineStyles: string[]): void {
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith('on')) fail(`<${el.localName}> has inline handler ${name}.`, 'invalid');
    if (name === 'style') inlineStyles.push(convertHtmlMotionCss(attr.value, 'an inline style'));
    if (name === 'srcset') fail('srcset is not supported.', 'unsupported');
    if (name === 'data-composition-src' || name === 'data-composition-file') fail('nested compositions are not supported.', 'unsupported');
    const isRef = name === 'href' || name === 'xlink:href' || (name === 'src' && el.localName !== 'img');
    if (isRef && !attr.value.trim().startsWith('#')) {
      fail(`<${el.localName}> ${name}="${attr.value.slice(0, 60)}" is external; only #id references are supported.`, 'unsupported');
    }
  }
}

function bindImages(root: DomLikeElement, defs: ParamDef[], assets: Record<string, string>): string[] {
  const used = new Set(defs.map((d) => d.key));
  const keyByPath = new Map<string, string>();
  const keys: string[] = [];
  for (const img of Array.from(root.querySelectorAll('img'))) {
    const src = (img.getAttribute('src') ?? '').trim();
    if (/^data:image\/(?:png|jpeg|gif|webp|avif)[;,]/i.test(src)) continue;
    let path: string;
    try {
      path = normalizeMotionLocalPath(src, 'image src', 'Motion import');
    } catch (err) {
      if (err instanceof MotionImportError && err.reason === 'unsupported') fail('Images must use a project-local PNG, JPEG, GIF, or WebP path.', 'unsupported');
      throw err;
    }
    if (!IMAGE_EXT_RE.test(path)) fail('Images must use a project-local PNG, JPEG, GIF, or WebP path.', 'unsupported');
    let key = keyByPath.get(path);
    if (!key) {
      if (defs.length >= MAX_PARAM_DEFS) fail(`at most ${MAX_PARAM_DEFS} parameters are supported.`, 'invalid');
      const stem = (path.split('/').pop() ?? 'image').replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_]/g, '_') || 'image';
      const base = `image_${stem}`.slice(0, 60);
      key = base;
      for (let n = 2; used.has(key) || !isSafeParamKey(key); n += 1) key = `${base}_${n}`;
      used.add(key);
      keyByPath.set(path, key);
      assets[key] = path;
      keys.push(key);
      defs.push({ key, type: 'image', label: humanizeParamLabel(key).slice(0, 128), default: '' });
    }
    img.removeAttribute('src');
    img.setAttribute('data-exec-slot', key);
  }
  return keys;
}

function processTimedBeatElement(el: DomLikeElement, beats: MotionBeat[], usedBeatIds: Set<string>): void {
  const rawStart = el.getAttribute('data-start');
  const rawDur = el.getAttribute('data-duration');
  if (rawStart !== null && rawDur !== null) {
    const startSec = Number(rawStart), durSec = Number(rawDur);
    if (!Number.isFinite(startSec) || startSec < 0) fail(`beat data-start="${rawStart}" must be a non-negative number.`);
    if (!Number.isFinite(durSec) || durSec <= 0) fail(`beat data-duration="${rawDur}" must be a positive number.`);
    const baseId = (el.getAttribute('id') ?? el.getAttribute('data-hf-id') ?? '').trim() || `beat-${beats.length + 1}`;
    let id = baseId;
    for (let n = 2; usedBeatIds.has(id); n += 1) id = `${baseId}-${n}`;
    usedBeatIds.add(id);
    const explicitName = (el.getAttribute('data-name') ?? el.getAttribute('aria-label') ?? '').trim();
    const label = explicitName ? sanitizeDisplayName(explicitName, id) : humanizeParamLabel(id);
    beats.push({ id, label, startMs: Math.round(startSec * 1000), durationMs: Math.round(durSec * 1000) });
  }
  if (rawStart !== null) { el.setAttribute('data-exec-beat-start', rawStart); el.removeAttribute('data-start'); }
  if (rawDur !== null) { el.setAttribute('data-exec-beat-duration', rawDur); el.removeAttribute('data-duration'); }
  if (el.classList.contains('clip')) {
    const kept = (el.getAttribute('class') ?? '').split(/\s+/).filter((c) => c && c !== 'clip');
    if (kept.length > 0) el.setAttribute('class', kept.join(' '));
    else el.removeAttribute('class');
  }
}

function collectScripts(doc: DomLikeDocument, compositionId: string, validatePreviewSyntax: boolean, rewriteBeats: boolean): { timeline: string } {
  const inline: string[] = [];
  for (const script of Array.from(doc.querySelectorAll('script'))) {
    const src = script.getAttribute('src');
    const type = (script.getAttribute('type') ?? '').trim().toLowerCase();
    if (type && type !== 'text/javascript' && type !== 'application/javascript') fail(`script type "${type}" is not supported.`, 'unsupported');
    if (src !== null) {
      if (!isGsapScriptSrc(src)) fail('Only the standard GSAP runtime script is supported. Exec supplies its own copy.', 'unsupported');
    } else if ((script.textContent ?? '').trim()) {
      inline.push(script.textContent ?? '');
    }
    script.remove();
  }
  if (inline.length !== 1) fail(`expected exactly one inline timeline script, found ${inline.length}.`, 'unsupported');
  const source = inline[0]!;
  if (!PAUSED_TIMELINE_RE.test(source)) fail('the timeline must be created with gsap.timeline({ paused: true }).', 'unsupported');
  const escapedId = compositionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const literal = new RegExp(`(__timelines\\s*\\[\\s*)(["'])${escapedId}\\2(\\s*\\])`, 'g');
  const totalRefs = (source.match(/__timelines\s*\[/g) ?? []).length;
  const ownRefs = (source.match(literal) ?? []).length;
  if (ownRefs < 1 || totalRefs !== ownRefs) fail(`the script must register exactly one timeline as window.__timelines["${compositionId}"].`, 'invalid');
  let timeline = source.replace(literal, (_m, pre: string, _q, post: string) => `${pre}"$ID"${post}`).trim();
  if (rewriteBeats) {
    timeline = timeline
      .replace(/(\.\s*dataset\s*\.\s*)start(?![A-Za-z0-9_$])/g, '$1execBeatStart')
      .replace(/(\.\s*dataset\s*\.\s*)duration(?![A-Za-z0-9_$])/g, '$1execBeatDuration')
      .replace(/(\b(?:getAttribute|hasAttribute)\s*\(\s*)(['"])data-start\2(\s*\))/g, '$1$2data-exec-beat-start$2$3')
      .replace(/(\b(?:getAttribute|hasAttribute)\s*\(\s*)(['"])data-duration\2(\s*\))/g, '$1$2data-exec-beat-duration$2$3');
  }
  if (validatePreviewSyntax) validatePreviewMotionScript(timeline);
  return { timeline };
}

export function convertHtmlMotion(html: string, options: ConvertHtmlMotionOptions = {}): HtmlMotionImport {
  if ((html.match(/<template\b/gi) ?? []).length > 1) fail('nested or multiple <template> elements are not supported.', 'unsupported');
  const tplMatch = /<template\b[^>]*>([\s\S]*)<\/template>/i.exec(html);
  const innerHtml = tplMatch ? (tplMatch[1] ?? '') : html;
  const { document } = parseHTML(
    /^\s*(?:<!doctype\s+html[^>]*>\s*)?<html[\s>]/i.test(innerHtml) ? innerHtml : `<!doctype html><html><body>${innerHtml}</body></html>`,
  ) as unknown as { document: DomLikeDocument };
  const roots = Array.from(document.querySelectorAll('[data-composition-id]'));
  if (roots.length !== 1) {
    fail(roots.length === 0 ? 'no [data-composition-id] root found.' : 'nested or multiple compositions are not supported.', roots.length === 0 ? 'invalid' : 'unsupported');
  }
  const root = roots[0]!;
  const compositionId = (root.getAttribute('data-composition-id') ?? '').trim();
  if (!compositionId) fail('data-composition-id is empty.', 'invalid');
  if (!COMPOSITION_ID_RE.test(compositionId)) fail('data-composition-id must be 1 to 128 letters, digits, dots, underscores, or hyphens.', 'invalid');
  if (root.localName !== 'div') fail('the composition root must be a <div>.', 'invalid');

  const rawTitle = (root.getAttribute('data-name') ?? '').trim() || (document.querySelector('title')?.textContent ?? '').trim() || compositionId;
  const title = sanitizeDisplayName(rawTitle, compositionId);
  const fb = options.fallbackCanvas;
  const width = positiveInt(root.getAttribute('data-width'), 'data-width', fb?.width);
  const height = positiveInt(root.getAttribute('data-height'), 'data-height', fb?.height);
  const fps = positiveInt(root.getAttribute('data-fps'), 'data-fps', fb?.fps ?? 30);
  const durationSeconds = positiveNumber(root.getAttribute('data-duration'), 'data-duration', fb?.durationSeconds);
  const childVariables = root.getAttribute('data-composition-variables') ?? document.documentElement.getAttribute('data-composition-variables');
  const mergedDefs = mergeMotionVariables({
    inheritedVariables: options.inheritedVariables, childVariables, mountVariables: options.mountVariables, mountOverrides: options.mountOverrides,
  });

  const managedFonts = options.managedFonts !== false;
  const allowTimedBeats = options.allowTimedBeats !== false;
  const fonts: Record<string, string> = {};
  const styles = Array.from(document.querySelectorAll('style')).map((style) => {
    const converted = convertHtmlMotionCss(style.textContent ?? '', '<style>', fonts, managedFonts);
    style.remove();
    return converted.trim();
  });

  for (const child of Array.from(document.body.children)) {
    if (child !== root && child.localName !== 'script') fail(`unexpected top-level <${child.localName}> outside the composition root.`, 'unsupported');
  }
  for (const tag of FORBIDDEN_TAGS) {
    if (root.querySelector(tag)) fail(`<${tag}> is not supported in a single graphics composition.`, 'unsupported');
  }

  const inlineStyles: string[] = [], beats: MotionBeat[] = [], usedBeatIds = new Set<string>();
  let rewroteBeatAttrs = false;
  checkAttributes(root, inlineStyles);
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.localName === 'script') continue;
    checkAttributes(el, inlineStyles);
    if (el.hasAttribute('data-start') || el.hasAttribute('data-duration') || el.classList.contains('clip')) {
      if (!allowTimedBeats) fail('Timed child elements need to be animated by the imported timeline.', 'unsupported');
      processTimedBeatElement(el, beats, usedBeatIds);
      rewroteBeatAttrs = true;
    }
  }
  const { timeline } = collectScripts(document, compositionId, options.validatePreviewSyntax !== false, rewroteBeatAttrs);
  const fontProblems = fontAliasProblems({ styles, inlineStyles, script: timeline });
  if (fontProblems.length > 0) fail(`font aliasing is unsupported for ${fontProblems.join('; ')}. Use plain font-family declarations with local WOFF2 files.`, 'unsupported');
  beats.sort((a, b) => a.startMs - b.startMs);

  const assets: Record<string, string> = {};
  const slotKeys = bindImages(root, mergedDefs, assets);
  const { boundDefs, unboundVariables, binder } = validateMotionControls({
    root, defs: mergedDefs, styles, inlineStyles, script: timeline, slotKeys,
  });

  const rootId = (root.getAttribute('id') ?? '').trim();
  const rootClass = (root.getAttribute('class') ?? '').trim();
  const rootStyle = (root.getAttribute('style') ?? '').trim();
  const usesRootOrCssVar =
    /#root\b|getElementById\s*\(\s*(['"`])root\1|\[data-composition-id\b/.test(timeline) ||
    styles.some((s) => /#root\b|\[data-composition-id\b|var\(\s*--/.test(s)) ||
    inlineStyles.some((s) => /var\(\s*--/.test(s));
  const serializedChildren = serializeSafeChildNodes(root);
  let inner = serializedChildren;
  const finalStyles = [...styles.filter(Boolean)];
  if (rootId || rootClass || rootStyle || usesRootOrCssVar) {
    const effectiveId = rootId || 'root';
    const attrs = [` id="${escapeAttrValue(effectiveId)}"`, rootClass ? ` class="${escapeAttrValue(rootClass)}"` : '', rootStyle ? ` style="${escapeAttrValue(rootStyle)}"` : ''].join('');
    inner = `<div${attrs}>${serializedChildren}</div>`;
    finalStyles.unshift(`#${escapeCssIdentifier(effectiveId)} { width: 100%; height: 100%; position: relative; box-sizing: border-box; }`);
  }
  const parts = [
    ...finalStyles.map((css) => `  <style>\n${css}\n  </style>`),
    `  <div data-composition-id="$ID" data-width="$W" data-height="$H">${inner}</div>`,
    `  <script>\n    ${binder ? `{\n    ${binder}\n    }\n    ` : ''}${timeline}\n  </script>`,
  ];
  return {
    html: `<template>\n${parts.join('\n')}\n</template>`,
    compositionId, title, width, height, fps, durationSeconds,
    paramDefs: boundDefs, unboundVariables, assets, fonts, beats,
  };
}
