import { parseHTML } from 'linkedom';
import {
  type DomLikeDocument,
  type DomLikeElement,
  MotionImportError,
  normalizeHyperframesLocalPath,
  type MotionImportReason,
} from './import-hyperframes-helpers.js';

/**
 * Static classifier for a HyperFrames root index.html. Nothing is executed or fetched.
 */
export interface HyperframesEntry {
  sourcePath: string;
  width: number;
  height: number;
  fps: number;
  durationSeconds: number;
  rawVariables?: string | null;
  mountVariables?: string | null;
  mountOverrides?: Record<string, string>;
  soundtrack?: {
    path: string;
    startSeconds: number;
    durationSeconds: number;
    explicitDuration: boolean;
    volume: number;
  };
}

const DEFAULT_FPS = 30;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const INT_RE = /^\d+$/;
const AUDIO_EXT_RE = /\.(?:wav|mp3|m4a|aac|aiff)$/i;
const SCENE_EXT_RE = /\.html?$/i;
const GSAP_FILE_RE = /(?:^|\/)gsap(?:\.min)?\.js$/i;
const GSAP_CDN_RE = /^https:\/\/(?:cdn\.jsdelivr\.net\/npm\/gsap@[\w.^~-]+|cdnjs\.cloudflare\.com\/ajax\/libs\/gsap\/[\w.]+|unpkg\.com\/gsap@[\w.^~-]+)\/(?:dist\/)?gsap(?:\.min)?\.js$/i;
const HEAD_TAGS: Readonly<Record<string, true>> = { meta: true, title: true, script: true };
const ROOT_ATTRS: Readonly<Record<string, true>> = {
  'data-composition-id': true, 'data-width': true, 'data-height': true, 'data-duration': true,
  'data-fps': true, 'data-start': true, 'data-composition-variables': true, id: true, class: true,
};
const MOUNT_ATTRS: Readonly<Record<string, true>> = {
  'data-composition-src': true, 'data-composition-id': true, 'data-start': true, 'data-duration': true,
  'data-track-index': true, 'data-track-kind': true, 'data-composition-variables': true, id: true, class: true,
};
const AUDIO_ATTRS: Readonly<Record<string, true>> = {
  src: true, 'data-start': true, 'data-duration': true, 'data-volume': true, 'data-track-index': true,
  id: true, class: true, preload: true,
};

function fail(message: string, reason: MotionImportReason = 'invalid'): never {
  throw new MotionImportError(reason, `HyperFrames entry: ${message}`);
}
function num(raw: string | null, name: string): number {
  const text = (raw ?? '').trim();
  if (!NUMBER_RE.test(text)) return fail(`${name}="${raw ?? ''}" must be a plain number.`);
  const value = Number(text);
  if (!Number.isFinite(value)) return fail(`${name}="${raw}" must be finite.`);
  return value;
}

function positive(raw: string | null, name: string): number {
  const value = num(raw, name);
  if (value <= 0) fail(`${name}="${raw}" must be greater than 0.`);
  return value;
}

function dimension(raw: string | null, name: string): number {
  if (raw === null || !INT_RE.test(raw.trim())) return fail(`root needs a whole-number ${name}.`);
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value <= 0) fail(`root ${name}="${raw}" must be a positive whole number.`);
  return value;
}

function checkAttrs(
  el: { attributes: ArrayLike<{ name: string }> },
  allowed: Readonly<Record<string, true>>,
  label: string,
  allowDataVarPrefix = false,
): void {
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (allowDataVarPrefix && name.startsWith('data-var-') && name.length > 9) continue;
    if (!Object.hasOwn(allowed, name)) fail(`${label} has unsupported attribute "${name}".`, 'unsupported');
  }
}

function localPath(raw: string | null, label: string): string {
  return normalizeHyperframesLocalPath(raw, label, 'HyperFrames entry');
}

export function isGsapScriptSrc(rawSrc: string): boolean {
  const url = rawSrc.trim();
  if (GSAP_CDN_RE.test(url)) return true;
  try {
    return GSAP_FILE_RE.test(normalizeHyperframesLocalPath(url, 'script src', 'HyperFrames entry'));
  } catch {
    return false;
  }
}

const DUMMY_TO_CHAIN =
  '(?:\\.\\s*to\\s*\\(\\s*\\{\\s*(?:[A-Za-z_$][\\w$]*\\s*:\\s*[+-]?\\d+(?:\\.\\d+)?\\s*)?\\}\\s*,\\s*\\{\\s*(?:[A-Za-z_$][\\w$]*\\s*:\\s*(?:[+-]?\\d+(?:\\.\\d+)?|\'none\'|"none")\\s*,\\s*)*duration\\s*:\\s*[+-]?\\d+(?:\\.\\d+)?(?:\\s*,\\s*[A-Za-z_$][\\w$]*\\s*:\\s*(?:[+-]?\\d+(?:\\.\\d+)?|\'none\'|"none"))*\\s*,?\\s*\\}\\s*(?:,\\s*0\\s*)?\\))';
const DUMMY_TIMELINES_INIT_RE = /^(?:window\.)?__timelines\s*=\s*(?:window\.)?__timelines\s*\|\|\s*\{\s*\}$/;
const DUMMY_TL_DECL_RE = new RegExp(`^(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*gsap\\s*\\.\\s*timeline\\s*\\(\\s*\\{\\s*paused\\s*:\\s*true\\s*\\}\\s*\\)${DUMMY_TO_CHAIN}?$`);
const DUMMY_REG_INLINE_RE = new RegExp(`^(?:window\\.)?__timelines\\s*\\[\\s*(["'])[\\w.-]+\\1\\s*\\]\\s*=\\s*gsap\\s*\\.\\s*timeline\\s*\\(\\s*\\{\\s*paused\\s*:\\s*true\\s*\\}\\s*\\)${DUMMY_TO_CHAIN}?$`);
const DUMMY_TO_STMT_RE = new RegExp(`^([A-Za-z_$][\\w$]*)\\s*${DUMMY_TO_CHAIN}$`);
const DUMMY_REG_VAR_RE = /^(?:window\.)?__timelines\s*\[\s*(["'])[\w.-]+\1\s*\]\s*=\s*([A-Za-z_$][\w$]*)$/;

export function isIgnorableRootTimelineScript(rawCode: string): boolean {
  let code = rawCode.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim();
  const iife = /^\(\s*(?:function\s*\(\s*\)|\(\s*\)\s*=>)\s*\{([\s\S]*)\}\s*\)\s*\(\s*\)\s*;?$/.exec(code);
  if (iife) code = (iife[1] ?? '').trim();
  if (!code) return false;
  const collapsed = code.replace(/\n\s*\./g, '.');
  const statements = collapsed.split(/;|\n/).map((s) => s.trim()).filter(Boolean);
  if (statements.length === 0) return false;
  const tlVars = new Set<string>();
  for (const stmt of statements) {
    if (DUMMY_TIMELINES_INIT_RE.test(stmt) || DUMMY_REG_INLINE_RE.test(stmt)) continue;
    const decl = DUMMY_TL_DECL_RE.exec(stmt);
    if (decl?.[1]) { tlVars.add(decl[1]); continue; }
    const toCall = DUMMY_TO_STMT_RE.exec(stmt);
    if (toCall?.[1] && tlVars.has(toCall[1])) continue;
    const regVar = DUMMY_REG_VAR_RE.exec(stmt);
    if (regVar?.[2] && tlVars.has(regVar[2])) continue;
    return false;
  }
  return true;
}

function checkScripts(doc: DomLikeDocument): void {
  for (const script of Array.from(doc.querySelectorAll('script'))) {
    const src = script.getAttribute('src');
    const type = (script.getAttribute('type') ?? '').trim().toLowerCase();
    if (src !== null) {
      for (const attr of Array.from(script.attributes)) {
        const name = attr.name.toLowerCase();
        if (!['src', 'integrity', 'crossorigin', 'defer', 'async', 'type'].includes(name)) fail(`script has unsupported attribute "${name}".`, 'unsupported');
      }
      if (type && type !== 'text/javascript') fail(`script type "${type}" is not supported.`, 'unsupported');
      if (script.textContent?.trim()) fail('script has both src and inline code.', 'invalid');
      if (!isGsapScriptSrc(src.trim())) { localPath(src.trim(), 'script src'); fail(`script "${src.trim()}" is not a known GSAP runtime.`, 'unsupported'); }
      continue;
    }
    if (type && type !== 'text/javascript') fail('only plain JavaScript is supported.', 'unsupported');
    if (!isIgnorableRootTimelineScript(String(script.textContent ?? ''))) {
      fail('inline script is not an ignorable empty timeline; wrapper animation or speed automation is unsupported.', 'unsupported');
    }
  }
}

export function parseHyperframesEntry(html: string): HyperframesEntry | undefined {
  const { document } = parseHTML(html) as unknown as { document: DomLikeDocument };
  const mounts = Array.from(document.querySelectorAll('[data-composition-src]'));
  if (mounts.length === 0) return undefined;
  if (mounts.length > 1) fail(`found ${mounts.length} scene mounts; only one scene is supported (repeat mounts are not flattened).`, 'scene_count');

  const roots = Array.from(document.querySelectorAll('[data-composition-id]'));
  const root = roots.find((el) => !el.hasAttribute('data-composition-src'));
  const extraRoots = roots.filter((el) => el !== root && !el.hasAttribute('data-composition-src'));
  if (!root) return fail('wrapper needs a root with data-composition-id.', 'invalid');
  if (extraRoots.length > 0) fail('more than one root composition found.', 'unsupported');
  checkAttrs(root, ROOT_ATTRS, 'root');
  if (root.hasAttribute('data-start') && num(root.getAttribute('data-start'), 'root data-start') !== 0) {
    fail('root data-start must be 0.', 'unsupported');
  }
  const width = dimension(root.getAttribute('data-width'), 'data-width');
  const height = dimension(root.getAttribute('data-height'), 'data-height');
  const durationSeconds = positive(root.getAttribute('data-duration'), 'root data-duration');
  const fps = root.hasAttribute('data-fps') ? positive(root.getAttribute('data-fps'), 'root data-fps') : DEFAULT_FPS;

  // Nothing but head metadata and scripts may live outside the root.
  for (const el of Array.from(document.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase();
    if (['html', 'head', 'body'].includes(tag) || el === root) continue;
    if (root.contains(el)) continue;
    if (!Object.hasOwn(HEAD_TAGS, tag)) fail(`<${tag}> outside the root composition is unsupported.`, 'unsupported');
  }
  checkScripts(document);

  const mount = mounts[0]!;
  if (mount.parentNode !== root) fail('the scene mount must be a direct child of the root.', 'unsupported');
  if (mount.tagName.toLowerCase() !== 'div') fail('the scene mount must be a <div>.', 'invalid');
  const audios: DomLikeElement[] = [];
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase();
    if (el === mount || tag === 'script') continue;
    if (tag === 'audio' && el.parentNode === root) { audios.push(el); continue; }
    if (mount.contains(el)) fail('the scene mount must be empty.', 'unsupported');
    fail(`<${tag}> inside the wrapper is unsupported (extra clips are not flattened).`, 'unsupported');
  }
  if (audios.length > 1) fail(`found ${audios.length} audio elements; at most one soundtrack is supported.`, 'unsupported');

  checkAttrs(mount, MOUNT_ATTRS, 'scene mount', true);
  const mountStart = mount.hasAttribute('data-start') ? num(mount.getAttribute('data-start'), 'scene data-start') : 0;
  if (mountStart !== 0) fail('the scene must start at 0.', 'unsupported');
  if (mount.hasAttribute('data-duration')
    && Math.abs(positive(mount.getAttribute('data-duration'), 'scene data-duration') - durationSeconds) > 1e-6) {
    fail('the scene must span the full root duration (trimmed scenes are unsupported).', 'unsupported');
  }
  const sourcePath = localPath(mount.getAttribute('data-composition-src'), 'data-composition-src');
  if (!SCENE_EXT_RE.test(sourcePath)) fail(`scene "${sourcePath}" must be an .html file.`, 'invalid');

  const rawVariables = root.getAttribute('data-composition-variables')
    ?? document.documentElement.getAttribute('data-composition-variables');
  const mountVariables = mount.getAttribute('data-composition-variables');
  const mountOverrides: Record<string, string> = {};
  for (const attr of Array.from(mount.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower.startsWith('data-var-') && lower.length > 9) {
      mountOverrides[attr.name.slice(9)] = attr.value;
    }
  }

  const entry: HyperframesEntry = {
    sourcePath,
    width,
    height,
    fps,
    durationSeconds,
    ...(rawVariables !== null ? { rawVariables } : {}),
    ...(mountVariables !== null ? { mountVariables } : {}),
    ...(Object.keys(mountOverrides).length > 0 ? { mountOverrides } : {}),
  };
  const audio = audios[0];
  if (audio) {
    checkAttrs(audio, AUDIO_ATTRS, 'audio');
    if (audio.querySelector('*')) fail('audio must use src, not nested <source>.', 'unsupported');
    if (audio.hasAttribute('data-track-index') && !/^\d+$/.test((audio.getAttribute('data-track-index') ?? '').trim())) {
      fail('audio data-track-index must be a whole number.', 'invalid');
    }
    const path = localPath(audio.getAttribute('src'), 'audio src');
    if (!AUDIO_EXT_RE.test(path)) fail(`audio "${path}" has an unsupported file type.`, 'unsupported');
    const startSeconds = audio.hasAttribute('data-start') ? num(audio.getAttribute('data-start'), 'audio data-start') : 0;
    if (startSeconds < 0 || startSeconds >= durationSeconds) fail('audio data-start must fall inside the root duration.', 'invalid');
    const available = durationSeconds - startSeconds;
    const explicitDuration = audio.hasAttribute('data-duration');
    const audioDuration = explicitDuration ? positive(audio.getAttribute('data-duration'), 'audio data-duration') : available;
    if (audioDuration > available + 1e-6) fail('audio runs past the root duration; trim it explicitly.', 'invalid');
    const volume = audio.hasAttribute('data-volume') ? num(audio.getAttribute('data-volume'), 'audio data-volume') : 1;
    if (volume < 0 || volume > 1) fail('audio data-volume must be between 0 and 1.', 'invalid');
    entry.soundtrack = { path, startSeconds, durationSeconds: audioDuration, explicitDuration, volume };
  }
  return entry;
}
