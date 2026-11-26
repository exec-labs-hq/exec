import { parseHTML } from 'linkedom';
import { isCssColor } from '../model/css-color.js';
import type { MotionBeat, ParamDef, ParamValue } from '../model/types.js';
import { filterVariableOverridesForBoundDefs, parseLegacyMountDefaults, parseVariableOverridesJson, type UnboundHyperframesVariable } from './import-hyperframes-controls.js';
import { isGsapScriptSrc, isIgnorableRootTimelineScript } from './import-hyperframes-entry.js';
import {
  type DomLikeDocument, type DomLikeElement, escapeAttrValue, MotionImportError,
  normalizeHyperframesLocalPath, sanitizeDisplayName, serializeSafeChildNodes, stripCssComments,
} from './import-hyperframes-helpers.js';
import { convertHyperframesCss, convertHyperframesMotion } from './import-hyperframes.js';
import { utf8ByteLength } from './types.js';

export interface GraphLimits { readonly maxNodes: number; readonly maxDepth: number; readonly maxPlacements: number; readonly maxTotalSourceBytes: number; readonly maxAssets: number; readonly maxBeats: number; }
export const DEFAULT_GRAPH_LIMITS: GraphLimits = { maxNodes: 32, maxDepth: 4, maxPlacements: 60, maxTotalSourceBytes: 2 * 1024 * 1024, maxAssets: 256, maxBeats: 128 };
export type GraphDiagnosticCode =
  | 'cycle' | 'missing_file' | 'nested_composition' | 'inline_composition' | 'embedded_media'
  | 'playback_rate' | 'cross_composition_effect' | 'unsupported_script' | 'invalid_timing'
  | 'duplicate_id' | 'path_escape' | 'size_limit' | 'depth_limit' | 'node_limit'
  | 'invalid_source' | 'unsupported_font' | 'unbound_variable' | 'invalid_override';
export interface GraphDiagnostic { severity: 'error' | 'warning'; code: GraphDiagnosticCode; message: string; sceneId?: string; relativePath?: string; recoverable?: boolean; }
export interface HyperframesSourceDefinition {
  sourcePath: string; kind: 'composition' | 'root_overlay'; compositionId: string; title: string;
  html: string; width: number; height: number; fps: number; durationSeconds: number;
  paramDefs: ParamDef[]; unboundVariables: UnboundHyperframesVariable[]; assets: Record<string, string>; fonts: Record<string, string>; beats: MotionBeat[];
}
export interface HyperframesPlacement {
  id: string; authoredId: string; name: string; kind: 'composition' | 'root_overlay'; sourcePath: string;
  startSeconds: number; durationSeconds: number; sourceInSeconds: number; trackIndex: number; scope: 'full' | 'overlay';
  variableOverrides: Record<string, ParamValue>; beats: MotionBeat[]; sharedSource: boolean;
}
export interface HyperframesSoundtrack { id: string; path: string; startSeconds: number; durationSeconds: number; explicitDuration: boolean; volume: number; trackIndex: number; }
export interface HyperframesProjectAnalysis {
  ok: boolean; entryPath: string; title: string; canvas: { width: number; height: number; fps: number; durationSeconds: number };
  rootBackground?: string; definitions: Record<string, HyperframesSourceDefinition>; placements: HyperframesPlacement[];
  soundtracks: HyperframesSoundtrack[]; diagnostics: GraphDiagnostic[]; sourcesRead: Record<string, string>;
}
export interface AnalyzeHyperframesProjectOptions { readonly readFile: (relPath: string) => Promise<string | undefined>; readonly entryPath?: string; readonly limits?: Partial<GraphLimits>; }

const AUDIO_EXT_RE = /\.(?:wav|mp3|m4a|aac|aiff|ogg)$/i;
const SCENE_EXT_RE = /\.html?$/i;
const MEDIA_TAGS: Readonly<Record<string, true>> = { video: true, audio: true, source: true, track: true, canvas: true, iframe: true, object: true, embed: true };
const HEAD_ONLY_TAGS: Readonly<Record<string, true>> = { html: true, head: true, body: true, meta: true, title: true, style: true, script: true };
const CROSS_EFFECT_ATTRS = ['data-transition', 'data-effect', 'data-cross-effect', 'data-blend-mode'];

function parseCssTopBlocks(css: string): Array<{ header: string; body: string }> {
  const clean = stripCssComments(css), blocks: Array<{ header: string; body: string }> = [];
  for (let i = 0; i < clean.length; ) {
    while (i < clean.length && /\s/.test(clean[i]!)) i += 1;
    const hStart = i;
    while (i < clean.length && clean[i] !== '{' && clean[i] !== ';') i += 1;
    if (i >= clean.length) break;
    if (clean[i] === ';') { i += 1; continue; }
    const header = clean.slice(hStart, i).trim(), bStart = ++i;
    for (let d = 1; i < clean.length && d > 0; i += 1) d += clean[i] === '{' ? 1 : clean[i] === '}' ? -1 : 0;
    blocks.push({ header, body: clean.slice(bStart, i - 1).trim() });
  }
  return blocks;
}

function extractRootBackground(blocks: ReadonlyArray<{ header: string; body: string }>): string | undefined {
  let bg: string | undefined;
  for (const { header, body } of blocks) {
    if (header.startsWith('@') || !header.split(',').some((s) => /^(?:html|body|:root|#root|\[data-composition-id(?:=[^\]]+)?\])$/i.test(s.trim()))) continue;
    for (const decl of body.split(';')) {
      const m = /^\s*(background(?:-color)?)\s*:\s*(.+?)(?:\s*!important)?\s*$/i.exec(decl);
      if (m?.[2] && isCssColor(m[2].trim())) bg = m[2].trim();
    }
  }
  return bg;
}

function buildRootOverlayDefinition(
  el: DomLikeElement, id: string, rootBlocks: ReadonlyArray<{ header: string; body: string }>,
  canvas: { width: number; height: number; fps: number }, durationSeconds: number, entryPath: string,
): HyperframesSourceDefinition {
  const ids = new Set<string>(), classes = new Set<string>();
  for (const node of [el, ...Array.from(el.querySelectorAll('*'))]) {
    const nid = (node.getAttribute('id') ?? '').trim();
    if (nid) ids.add(nid);
    for (const cls of (node.getAttribute('class') ?? '').split(/\s+/)) if (cls && cls !== 'clip') classes.add(cls);
  }
  const cssBlocks = rootBlocks.flatMap(({ header, body }) => {
    if (/^@(?:font-face|keyframes)\b/i.test(header)) return [`${header} {\n${body}\n}`];
    if (header.startsWith('@')) return [];
    const matched = header.split(',').map((s) => s.trim()).filter((sel) =>
      [...ids].some((x) => new RegExp(`#${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`).test(sel)) ||
      [...classes].some((x) => new RegExp(`\\.${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`).test(sel)),
    );
    return matched.length > 0 ? [`${matched.join(', ')} {\n${body}\n}`] : [];
  });
  const fonts: Record<string, string> = {};
  const css = convertHyperframesCss(cssBlocks.join('\n'), '<style>', fonts, true).trim();
  const attrs = Array.from(el.attributes)
    .filter((a) => !['data-start', 'data-duration', 'data-track-index', 'data-playback-start', 'data-media-start'].includes(a.name.toLowerCase()))
    .map((a) => { const v = a.name.toLowerCase() === 'class' ? a.value.split(/\s+/).filter((c) => c && c !== 'clip').join(' ') : a.value; return v || a.name.toLowerCase() !== 'class' ? ` ${a.name}="${escapeAttrValue(v)}"` : ''; }).join('');
  const parts = [...(css ? [`  <style>\n${css}\n  </style>`] : []), `  <div data-composition-id="$ID" data-width="$W" data-height="$H"><div${attrs}>${serializeSafeChildNodes(el)}</div></div>`, `  <script>\n    var tl = gsap.timeline({ paused: true });\n    tl.to({}, { duration: ${durationSeconds} }, 0);\n    window.__timelines["$ID"] = tl;\n  </script>`];
  return {
    sourcePath: `${entryPath}#${id}`, kind: 'root_overlay', compositionId: id, title: sanitizeDisplayName((el.getAttribute('data-name') ?? '').trim() || id, id),
    html: `<template>\n${parts.join('\n')}\n</template>`, width: canvas.width, height: canvas.height, fps: canvas.fps, durationSeconds,
    paramDefs: [], unboundVariables: [], assets: {}, fonts, beats: [],
  };
}

const parseNum = (raw: string | null, fallback: number): number => (raw === null || raw.trim() === '' ? fallback : Number.isFinite(Number(raw)) ? Number(raw) : NaN);

export async function analyzeHyperframesProject(options: AnalyzeHyperframesProjectOptions): Promise<HyperframesProjectAnalysis> {
  const limits: GraphLimits = { ...DEFAULT_GRAPH_LIMITS, ...options.limits }, entryPath = options.entryPath ?? 'index.html';
  const diagnostics: GraphDiagnostic[] = [], sourcesRead: Record<string, string> = {}, definitions: Record<string, HyperframesSourceDefinition> = {};
  const placements: HyperframesPlacement[] = [], soundtracks: HyperframesSoundtrack[] = [];
  let totalBytes = 0, nodesRead = 0, totalAssets = 0;
  const bg: { current?: string } = {};
  const emptyCanvas = { width: 1920, height: 1080, fps: 30, durationSeconds: 0 };
  const result = (title = 'Motion', canvas = emptyCanvas): HyperframesProjectAnalysis => ({
    ok: diagnostics.every((d) => d.severity !== 'error') && placements.length > 0,
    entryPath, title, canvas, ...(bg.current ? { rootBackground: bg.current } : {}), definitions, placements, soundtracks, diagnostics, sourcesRead,
  });
  const pushErr = (code: GraphDiagnosticCode, message: string, relativePath?: string, sceneId?: string) => {
    diagnostics.push({ severity: 'error', code, message, ...(relativePath ? { relativePath } : {}), ...(sceneId ? { sceneId } : {}) });
  };
  const normPath = (raw: string | null, label: string, sceneId?: string): string | undefined => {
    try { return normalizeHyperframesLocalPath(raw, label, 'HyperFrames graph'); } catch (err) {
      const t = (raw ?? '').trim();
      const esc = /(?:^|\/)\.\.(?:\/|$)|^\/|^[A-Za-z]:|\\|\/\./.test(t) || (err instanceof MotionImportError && /stay inside|relative to|hidden/.test(err.message));
      pushErr(esc ? 'path_escape' : 'invalid_source', err instanceof Error ? err.message : `Invalid ${label}.`, t, sceneId);
      return undefined;
    }
  };
  async function readSource(relPath: string): Promise<string | undefined> {
    if (Object.hasOwn(sourcesRead, relPath)) return sourcesRead[relPath];
    if (nodesRead >= limits.maxNodes) { pushErr('node_limit', `Project exceeds max ${limits.maxNodes} composition nodes.`, relPath); return undefined; }
    const text = await options.readFile(relPath);
    if (text === undefined) { pushErr('missing_file', `Missing composition file "${relPath}".`, relPath); return undefined; }
    const bytes = utf8ByteLength(text);
    if (totalBytes + bytes > limits.maxTotalSourceBytes) { pushErr('size_limit', `Total source size exceeds ${limits.maxTotalSourceBytes} bytes.`, relPath); return undefined; }
    nodesRead += 1; totalBytes += bytes; sourcesRead[relPath] = text;
    return text;
  }
  const entryHtml = await readSource(entryPath);
  if (entryHtml === undefined) return result();
  const { document } = parseHTML(entryHtml) as unknown as { document: DomLikeDocument };
  const rootBlocks = parseCssTopBlocks(Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n'));
  bg.current = extractRootBackground(rootBlocks);
  if (document.querySelectorAll('[data-composition-src]').length === 0) {
    if (document.querySelector('video, audio')) { pushErr('embedded_media', 'Embedded <video> or <audio> inside a single composition is not supported.', entryPath); return result(); }
    try {
      const c = convertHyperframesMotion(entryHtml, { allowTimedBeats: true, managedFonts: true });
      if (c.beats.length > limits.maxBeats) pushErr('size_limit', `Composition exceeds max ${limits.maxBeats} beats.`, entryPath);
      if (Object.keys(c.assets).length + Object.keys(c.fonts).length > limits.maxAssets) pushErr('size_limit', `Project exceeds max ${limits.maxAssets} assets.`, entryPath);
      definitions[entryPath] = { sourcePath: entryPath, kind: 'composition', ...c };
      placements.push({ id: c.compositionId, authoredId: c.compositionId, name: c.title, kind: 'composition', sourcePath: entryPath, startSeconds: 0, durationSeconds: c.durationSeconds, sourceInSeconds: 0, trackIndex: 0, scope: 'full', variableOverrides: {}, beats: c.beats, sharedSource: false });
      return result(c.title, { width: c.width, height: c.height, fps: c.fps, durationSeconds: c.durationSeconds });
    } catch (err) {
      const m0 = err instanceof Error ? err.message : 'Invalid composition.';
      pushErr(/font aliasing is unsupported/i.test(m0) ? 'unsupported_font' : 'invalid_source', m0, entryPath);
      return result();
    }
  }
  const allRoots = Array.from(document.querySelectorAll('[data-composition-id]')).filter((el) => !el.hasAttribute('data-composition-src'));
  const root = allRoots[0];
  if (!root) { pushErr('invalid_source', 'Wrapper needs a root with data-composition-id.', entryPath); return result(); }
  if (allRoots.length > 1) pushErr('inline_composition', `Found ${allRoots.length - 1} extra inline composition roots.`, entryPath);
  for (const el of Array.from(document.querySelectorAll('*'))) if (el !== root && !root.contains(el) && !Object.hasOwn(HEAD_ONLY_TAGS, el.localName.toLowerCase())) pushErr('cross_composition_effect', `<${el.localName}> outside the root composition is not supported.`, entryPath);
  const width = parseNum(root.getAttribute('data-width'), NaN), height = parseNum(root.getAttribute('data-height'), NaN), fps = parseNum(root.getAttribute('data-fps'), 30), durationSeconds = parseNum(root.getAttribute('data-duration'), NaN);
  const canvas = { width: Number.isInteger(width) && width > 0 ? width : 1920, height: Number.isInteger(height) && height > 0 ? height : 1080, fps: Number.isInteger(fps) && fps > 0 ? fps : 30, durationSeconds: durationSeconds > 0 ? durationSeconds : 0 };
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0 || !Number.isInteger(fps) || fps <= 0 || !(durationSeconds > 0)) pushErr('invalid_timing', 'Root composition requires valid data-width, data-height, data-fps, and positive data-duration.', entryPath);
  const rootCompId = (root.getAttribute('data-composition-id') ?? 'main').trim() || 'main';
  const title = sanitizeDisplayName((root.getAttribute('data-name') ?? '').trim() || (document.querySelector('title')?.textContent ?? '').trim() || rootCompId, rootCompId);
  const inheritedVariables = root.getAttribute('data-composition-variables') ?? document.documentElement.getAttribute('data-composition-variables');
  for (const sc of Array.from(document.querySelectorAll('script'))) {
    const src = sc.getAttribute('src');
    if (src !== null) { if (!isGsapScriptSrc(src)) pushErr('unsupported_script', `Unsupported root script src "${src}".`, entryPath); }
    else if ((sc.textContent ?? '').trim() && !isIgnorableRootTimelineScript(sc.textContent ?? '')) pushErr('unsupported_script', 'Root inline script is not an ignorable paused/dummy timeline.', entryPath);
  }
  const visitedPaths = new Set<string>();
  async function visitChild(relPath: string, depth: number, stack: string[]): Promise<void> {
    if (depth > limits.maxDepth) { pushErr('depth_limit', `Composition nesting exceeds max depth ${limits.maxDepth}.`, relPath); return; }
    if (visitedPaths.has(relPath)) return;
    visitedPaths.add(relPath);
    const html = await readSource(relPath);
    if (html === undefined) return;
    const tpl = /<template\b[^>]*>([\s\S]*)<\/template>/i.exec(html), inner = tpl ? (tpl[1] ?? '') : html;
    const { document: cdoc } = parseHTML(/^\s*(?:<!doctype\s+html[^>]*>\s*)?<html[\s>]/i.test(inner) ? inner : `<!doctype html><html><body>${inner}</body></html>`) as unknown as { document: DomLikeDocument };
    const nested = Array.from(cdoc.querySelectorAll('[data-composition-src]'));
    if (nested.length > 0) {
      for (const nm of nested) {
        const rawNested = nm.getAttribute('data-composition-src');
        pushErr('nested_composition', `Nested composition "${rawNested ?? ''}" inside "${relPath}" is not supported.`, relPath);
        const nextPath = normPath(rawNested, 'data-composition-src');
        if (!nextPath) continue;
        if (stack.includes(nextPath)) pushErr('cycle', `Cycle detected: ${[...stack, nextPath].join(' -> ')}`, nextPath);
        else await visitChild(nextPath, depth + 1, [...stack, nextPath]);
      }
      return;
    }
    if (cdoc.querySelector('video, audio')) { pushErr('embedded_media', `Embedded <video> or <audio> inside "${relPath}" is not supported.`, relPath); return; }
    if (depth !== 1) return;
    try {
      const c = convertHyperframesMotion(html, { inheritedVariables, allowTimedBeats: true, managedFonts: true, fallbackCanvas: canvas });
      if (c.beats.length > limits.maxBeats) pushErr('size_limit', `"${relPath}" exceeds max ${limits.maxBeats} beats.`, relPath);
      totalAssets += Object.keys(c.assets).length + Object.keys(c.fonts).length;
      if (totalAssets > limits.maxAssets) pushErr('size_limit', `Project exceeds max ${limits.maxAssets} total assets.`, relPath);
      definitions[relPath] = { sourcePath: relPath, kind: 'composition', ...c };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid composition.';
      pushErr(/font aliasing is unsupported/i.test(msg) ? 'unsupported_font' : /script|syntax/i.test(msg) ? 'unsupported_script' : 'invalid_source', msg, relPath);
    }
  }
  const seenExplicitIds = new Set<string>(), usedIds = new Set<string>();
  const claimId = (explicitId: string, fallbackBase: string, relPath?: string): string => {
    if (explicitId) { if (seenExplicitIds.has(explicitId)) pushErr('duplicate_id', `Duplicate placement id "${explicitId}".`, relPath, explicitId); seenExplicitIds.add(explicitId); }
    let id = explicitId || fallbackBase;
    for (let n = 2; usedIds.has(id); n += 1) id = `${explicitId || fallbackBase}-${n}`;
    usedIds.add(id);
    return id;
  };
  const pendingMounts: Array<{ placement: HyperframesPlacement; rawOverrides: Record<string, unknown> }> = [];
  for (const el of Array.from(root.children)) {
    const tag = el.localName.toLowerCase();
    if (tag === 'script' || tag === 'style') continue;
    const relHint = el.getAttribute('data-composition-src') ?? entryPath;
    if (el.hasAttribute('data-playback-rate') && parseNum(el.getAttribute('data-playback-rate'), 1) !== 1) pushErr('playback_rate', `Unsupported data-playback-rate="${el.getAttribute('data-playback-rate')}".`, relHint, (el.getAttribute('id') ?? el.getAttribute('data-composition-id') ?? '') || undefined);
    if (CROSS_EFFECT_ATTRS.some((a) => el.hasAttribute(a))) pushErr('cross_composition_effect', 'Cross-composition effects or transitions on mounts are not supported.', relHint);
    if (el.hasAttribute('data-composition-src')) {
      if (placements.length + soundtracks.length >= limits.maxPlacements) { pushErr('size_limit', `Project exceeds max ${limits.maxPlacements} placements.`, entryPath); break; }
      if (el.children.length > 0) pushErr('inline_composition', 'Composition mount must be empty.', relHint);
      const explicitId = (el.getAttribute('id') ?? el.getAttribute('data-composition-id') ?? '').trim();
      const sourcePath = normPath(el.getAttribute('data-composition-src'), 'data-composition-src', explicitId || undefined);
      if (sourcePath && !SCENE_EXT_RE.test(sourcePath)) pushErr('invalid_source', `Scene "${sourcePath}" must be an .html file.`, sourcePath, explicitId || undefined);
      const startSeconds = parseNum(el.getAttribute('data-start'), 0), durSeconds = parseNum(el.getAttribute('data-duration'), canvas.durationSeconds - startSeconds);
      const sourceInSeconds = parseNum(el.getAttribute('data-playback-start') ?? el.getAttribute('data-media-start'), 0), trackIndex = parseNum(el.getAttribute('data-track-index'), 0);
      if (!(startSeconds >= 0) || !(durSeconds > 0) || !(sourceInSeconds >= 0) || !Number.isInteger(trackIndex) || trackIndex < 0 || (canvas.durationSeconds > 0 && startSeconds + durSeconds > canvas.durationSeconds + 1e-3)) pushErr('invalid_timing', `Invalid timing on mount "${explicitId || sourcePath || 'scene'}".`, sourcePath, explicitId || undefined);
      const rawOverrides: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      try { Object.assign(rawOverrides, parseLegacyMountDefaults(el.getAttribute('data-composition-variables'))); } catch (err) { pushErr('invalid_source', err instanceof Error ? err.message : 'Invalid data-composition-variables.', sourcePath, explicitId || undefined); }
      try { Object.assign(rawOverrides, parseVariableOverridesJson(el.getAttribute('data-variable-values'))); } catch (err) { pushErr('invalid_source', err instanceof Error ? err.message : 'Invalid data-variable-values.', sourcePath, explicitId || undefined); }
      for (const attr of Array.from(el.attributes)) if (attr.name.toLowerCase().startsWith('data-var-') && attr.name.length > 9) rawOverrides[attr.name.slice(9)] = attr.value;
      if (!sourcePath) { if (explicitId) claimId(explicitId, 'scene'); continue; }
      if (sourcePath === entryPath) { pushErr('cycle', `Cycle detected: ${entryPath} -> ${entryPath}`, sourcePath); continue; }
      const id = claimId(explicitId, (sourcePath.split('/').pop() ?? 'scene').replace(/\.[^.]+$/, ''), sourcePath);
      const placement: HyperframesPlacement = { id, authoredId: explicitId || id, name: sanitizeDisplayName((el.getAttribute('data-name') ?? '').trim() || id, id), kind: 'composition', sourcePath, startSeconds: Math.max(0, startSeconds), durationSeconds: Math.max(0, durSeconds), sourceInSeconds: Math.max(0, sourceInSeconds), trackIndex: Number.isInteger(trackIndex) && trackIndex >= 0 ? trackIndex : 0, scope: 'full', variableOverrides: {}, beats: [], sharedSource: false };
      placements.push(placement); pendingMounts.push({ placement, rawOverrides });
      await visitChild(sourcePath, 1, [entryPath, sourcePath]);
    } else if (tag === 'audio') {
      if (placements.length + soundtracks.length >= limits.maxPlacements) { pushErr('size_limit', `Project exceeds max ${limits.maxPlacements} placements.`, entryPath); break; }
      if (el.children.length > 0) pushErr('embedded_media', 'Audio element must use src, not nested <source>.', entryPath);
      const path = normPath(el.getAttribute('src'), 'audio src');
      if (path && !AUDIO_EXT_RE.test(path)) pushErr('embedded_media', `Audio "${path}" has an unsupported file type.`, path);
      const startSeconds = parseNum(el.getAttribute('data-start'), 0), explicitDuration = el.hasAttribute('data-duration'), durSeconds = parseNum(el.getAttribute('data-duration'), canvas.durationSeconds - startSeconds), volume = parseNum(el.getAttribute('data-volume'), 1), trackIndex = parseNum(el.getAttribute('data-track-index'), 0);
      if (!(startSeconds >= 0) || !(durSeconds > 0) || !(volume >= 0 && volume <= 1) || !Number.isInteger(trackIndex) || trackIndex < 0) pushErr('invalid_timing', `Invalid audio timing or volume on "${path ?? 'audio'}".`, path ?? entryPath);
      else if (path) { totalAssets += 1; if (totalAssets > limits.maxAssets) pushErr('size_limit', `Project exceeds max ${limits.maxAssets} total assets.`, entryPath); soundtracks.push({ id: (el.getAttribute('id') ?? '').trim() || `audio-${soundtracks.length + 1}`, path, startSeconds, durationSeconds: durSeconds, explicitDuration, volume, trackIndex }); }
    } else if (Object.hasOwn(MEDIA_TAGS, tag)) {
      pushErr('embedded_media', `Embedded <${tag}> element is not supported.`, entryPath);
    } else if (tag === 'div' && !el.hasAttribute('data-composition-id')) {
      const nestedInside = Array.from(el.querySelectorAll('[data-composition-src]'));
      if (nestedInside.length > 0) {
        for (const nm of nestedInside) {
          pushErr('nested_composition', `Nested mount "${nm.getAttribute('data-composition-src') ?? ''}" must be a direct child of root.`, entryPath);
          const p = normPath(nm.getAttribute('data-composition-src'), 'data-composition-src');
          if (p === entryPath) pushErr('cycle', `Cycle detected: ${entryPath} -> ${entryPath}`, p);
          else if (p) await visitChild(p, 2, [entryPath, p]);
        }
        continue;
      }
      if (el.querySelector('[data-composition-id]')) { pushErr('inline_composition', 'Nested inline composition inside root overlay is not supported.', entryPath); continue; }
      if (Array.from(el.querySelectorAll('*')).some((c) => Object.hasOwn(MEDIA_TAGS, c.localName.toLowerCase()))) { pushErr('embedded_media', 'Root overlay cannot contain embedded media elements.', entryPath); continue; }
      if (placements.length + soundtracks.length >= limits.maxPlacements) { pushErr('size_limit', `Project exceeds max ${limits.maxPlacements} placements.`, entryPath); break; }
      const explicitId = (el.getAttribute('id') ?? '').trim(), id = claimId(explicitId, `overlay-${placements.length + 1}`, entryPath);
      const startSeconds = parseNum(el.getAttribute('data-start'), 0), durSeconds = parseNum(el.getAttribute('data-duration'), canvas.durationSeconds - startSeconds), trackIndex = parseNum(el.getAttribute('data-track-index'), 1);
      if (!(startSeconds >= 0) || !(durSeconds > 0) || !Number.isInteger(trackIndex) || trackIndex < 0 || (canvas.durationSeconds > 0 && startSeconds + durSeconds > canvas.durationSeconds + 1e-3)) { pushErr('invalid_timing', `Invalid timing on root overlay "${id}".`, entryPath, id); continue; }
      const def = buildRootOverlayDefinition(el, id, rootBlocks, canvas, durSeconds, entryPath);
      totalAssets += Object.keys(def.fonts).length;
      if (totalAssets > limits.maxAssets) pushErr('size_limit', `Project exceeds max ${limits.maxAssets} total assets.`, entryPath);
      definitions[def.sourcePath] = def;
      placements.push({ id, authoredId: explicitId || id, name: def.title, kind: 'root_overlay', sourcePath: def.sourcePath, startSeconds, durationSeconds: durSeconds, sourceInSeconds: 0, trackIndex, scope: 'overlay', variableOverrides: {}, beats: [], sharedSource: false });
    } else {
      pushErr('inline_composition', `Unsupported <${tag}> inside wrapper root.`, entryPath);
    }
  }

  const refCounts = new Map<string, number>();
  for (const p of placements) refCounts.set(p.sourcePath, (refCounts.get(p.sourcePath) ?? 0) + 1);
  for (const { placement, rawOverrides } of pendingMounts) {
    placement.sharedSource = (refCounts.get(placement.sourcePath) ?? 0) > 1;
    const def = definitions[placement.sourcePath];
    if (!def) continue;
    placement.beats = def.beats;
    if (placement.sourceInSeconds >= def.durationSeconds) pushErr('invalid_timing', `Placement "${placement.id}" playback start (${placement.sourceInSeconds}s) exceeds source duration (${def.durationSeconds}s).`, placement.sourcePath, placement.id);
    const overrun = placement.sourceInSeconds + placement.durationSeconds - def.durationSeconds;
    if (placement.sourceInSeconds < def.durationSeconds && overrun > Math.max(1e-3, 0.5 / Math.max(1, def.fps))) pushErr('invalid_timing', `Placement "${placement.id}" source window ends at ${placement.sourceInSeconds + placement.durationSeconds}s, past source duration (${def.durationSeconds}s).`, placement.sourcePath, placement.id);
    const filtered = filterVariableOverridesForBoundDefs(rawOverrides, def.paramDefs);
    placement.variableOverrides = filtered.params;
    for (const inv of filtered.invalidKeys) diagnostics.push({ severity: 'warning', code: 'invalid_override', message: inv.message, sceneId: placement.id, relativePath: placement.sourcePath, recoverable: true });
  }
  return result(title, canvas);
}
