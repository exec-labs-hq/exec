/**
 * Read-only parser for OpenMotion `motion.md` reference packages (schema `motion-package-v1`).
 * Pure data in, data out: no file IO, no HTML or asset execution. All package prose is treated as data.
 */

export interface MotionGuideStage {
  start: number;
  end: number;
  label: string;
  status: string;
}

export interface MotionGuideDemo {
  id: string;
  src: string;
  duration: number;
  status: string;
}

export interface MotionGuideAsset {
  path: string;
}

export interface MotionGuide {
  /** The package Markdown, unchanged, for editable display. */
  markdown: string;
  width: number;
  height: number;
  durationSeconds: number;
  stages: MotionGuideStage[];
  demos: MotionGuideDemo[];
  assets: MotionGuideAsset[];
}

const MAX_INPUT_CHARS = 2_000_000;
const MAX_MARKDOWN_CHARS = 1_000_000;
const MAX_DIMENSION = 16_384;
const MAX_DURATION_SECONDS = 86_400;
const MAX_STAGES = 500;
const MAX_DEMOS = 50;
const MAX_ASSETS = 500;
const MAX_LABEL = 200;
const MAX_PATH = 260;
const MAX_ID = 100;
const MAX_STATUS = 40;

const SCHEMA = 'motion-package-v1';
const PURPOSE = 'style-guidance';
const DEMO_FENCE = /^ {0,3}```motion-demo[ \t]*\r?\n([\s\S]*?)\r?\n {0,3}```[ \t]*$/gm;

type Obj = Record<string, unknown>;

function fail(message: string): never {
  throw new Error(`Invalid motion guide: ${message}`);
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(name: string, text: string): unknown {
  if (typeof text !== 'string') fail(`${name} must be a string`);
  if (text.length > MAX_INPUT_CHARS) fail(`${name} is too large`);
  try {
    return JSON.parse(text);
  } catch {
    return fail(`${name} is not valid JSON`);
  }
}

function num(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${what} must be a number from ${min} to ${max}`);
  }
  return value;
}

function int(value: unknown, what: string): number {
  const n = num(value, what, 1, MAX_DIMENSION);
  if (!Number.isInteger(n)) fail(`${what} must be a whole number`);
  return n;
}

function text(value: unknown, what: string, max: number): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    fail(`${what} must be a non-empty string up to ${max} characters`);
  }
  // Control characters have no place in labels, ids or paths.
  if ([...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) fail(`${what} contains control characters`);
  return value;
}

function status(value: unknown, what: string): string {
  const s = text(value, what, MAX_STATUS);
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(s)) fail(`${what} is not a valid status`);
  return s;
}

/** A relative, forward-slash package path with no traversal, scheme, drive or absolute root. */
function safePath(value: unknown, what: string): string {
  const p = text(value, what, MAX_PATH);
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(p)) fail(`${what} must not be a URL or drive path`);
  if (p.startsWith('/') || p.startsWith('\\') || p.startsWith('//')) fail(`${what} must be relative`);
  if (p.includes('\\') || p.includes('%') || p.includes('?') || p.includes('#')) {
    fail(`${what} contains unsupported characters`);
  }
  for (const segment of p.split('/')) {
    if (segment === '' || segment === '.' || segment === '..' || segment.startsWith('.')) {
      fail(`${what} must not traverse directories`);
    }
  }
  return p;
}

function parseManifest(raw: string): { width: number; height: number; durationSeconds: number; assets: MotionGuideAsset[] } {
  const manifest = parseJson('manifest', raw);
  if (!isObj(manifest)) fail('manifest must be an object');
  if (manifest.schema !== SCHEMA) fail(`manifest schema must be ${SCHEMA}`);
  if (manifest.purpose !== PURPOSE) fail(`manifest purpose must be ${PURPOSE}`);
  if (!isObj(manifest.canvas)) fail('manifest canvas must be an object');
  const width = int(manifest.canvas.width, 'canvas width');
  const height = int(manifest.canvas.height, 'canvas height');
  const durationSeconds = num(manifest.durationSeconds, 'durationSeconds', 0.001, MAX_DURATION_SECONDS);
  if (!Array.isArray(manifest.assets)) fail('manifest assets must be a list');
  if (manifest.assets.length > MAX_ASSETS) fail('manifest has too many assets');
  const seen = new Set<string>();
  const assets: MotionGuideAsset[] = [];
  for (const entry of manifest.assets) {
    if (!isObj(entry)) fail('asset entries must be objects');
    const path = safePath(entry.path, 'asset path');
    if (seen.has(path)) fail(`duplicate asset path ${path}`);
    seen.add(path);
    assets.push({ path });
  }
  return { width, height, durationSeconds, assets };
}

function parseStages(raw: string, durationSeconds: number): MotionGuideStage[] {
  const timeline = parseJson('timeline', raw);
  if (!isObj(timeline)) fail('timeline must be an object');
  const list = timeline.narrativeStages;
  if (list === undefined) return [];
  if (!Array.isArray(list)) fail('narrativeStages must be a list');
  if (list.length > MAX_STAGES) fail('timeline has too many stages');
  // Stage times may overshoot the duration by a rounding hair, never by more.
  const limit = durationSeconds + 1;
  return list.map((entry, i) => {
    if (!isObj(entry)) fail(`stage ${i} must be an object`);
    const start = num(entry.start, `stage ${i} start`, 0, limit);
    const end = num(entry.end, `stage ${i} end`, 0, limit);
    if (end <= start) fail(`stage ${i} must end after it starts`);
    return {
      start,
      end,
      label: text(entry.label, `stage ${i} label`, MAX_LABEL),
      status: status(entry.status, `stage ${i} status`),
    };
  });
}

function parseDemos(markdown: string): MotionGuideDemo[] {
  const demos: MotionGuideDemo[] = [];
  const ids = new Set<string>();
  for (const match of markdown.matchAll(DEMO_FENCE)) {
    if (demos.length >= MAX_DEMOS) fail('too many demos');
    let block: unknown;
    try {
      block = JSON.parse(match[1] ?? '');
    } catch {
      fail('a motion-demo block is not valid JSON');
    }
    if (!isObj(block)) fail('a motion-demo block must be an object');
    const id = text(block.id, 'demo id', MAX_ID);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) fail(`demo id ${id} is not valid`);
    if (ids.has(id)) fail(`duplicate demo id ${id}`);
    ids.add(id);
    demos.push({
      id,
      src: safePath(block.src, `demo ${id} src`),
      duration: num(block.duration, `demo ${id} duration`, 0.001, MAX_DURATION_SECONDS),
      status: status(block.status, `demo ${id} status`),
    });
  }
  return demos;
}

/** Validate and extract the data of a motion-package-v1 style-guidance package. Throws on anything malformed. */
export function parseMotionGuide(input: { manifest: string; markdown: string; timeline: string }): MotionGuide {
  if (!isObj(input)) fail('input must be an object');
  if (typeof input.markdown !== 'string') fail('markdown must be a string');
  if (input.markdown.length > MAX_MARKDOWN_CHARS) fail('markdown is too large');
  const { width, height, durationSeconds, assets } = parseManifest(input.manifest);
  return {
    markdown: input.markdown,
    width,
    height,
    durationSeconds,
    stages: parseStages(input.timeline, durationSeconds),
    demos: parseDemos(input.markdown),
    assets,
  };
}
