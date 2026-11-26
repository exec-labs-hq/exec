import {
  decodeCssEscapes,
  extractAttrUrls,
  extractCssUrls,
  normalizeUrlForSchemeCheck,
  scanMotionHtml,
  stripJsCommentsAndStrings,
  type ScannedMotionHtml,
} from '../motion/html-scan.js';
import {
  lineAtOffset,
  MAX_MOTION_HTML_BYTES,
  utf8ByteLength,
  type MotionFinding,
} from '../motion/types.js';

export const MOTION_LINT_CODES = [
  'exec_param_undeclared',
  'exec_param_unused',
  'exec_no_network',
  'exec_nondeterministic',
  'exec_timeline_missing',
  'exec_duration_overrun',
  'exec_text_overflow',
  'exec_size',
  'exec_webkit_unsupported',
  'exec_host_visibility',
] as const;

export type MotionLintCode = (typeof MOTION_LINT_CODES)[number];

const EXTERNAL_RE = /^(?:https?:|wss?:|ftp:|\/\/)/i;

export function checkSizeRule(html: string, maxBytes: number, out: MotionFinding[]): void {
  const bytes = utf8ByteLength(html);
  if (bytes > maxBytes) {
    out.push({
      level: 'error',
      code: 'exec_size',
      line: 1,
      message: `Motion fragment size (${bytes} bytes) exceeds budget (${maxBytes} bytes).`,
      fix: 'Reduce inline markup, SVG paths, or styles to stay within the size budget.',
    });
  }
}

function checkCssWebkit(css: string, baseLine: number, out: MotionFinding[]): void {
  const clean = decodeCssEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  const bd = /(?:^|[\s;{])(-webkit-backdrop-filter|backdrop-filter)\s*:(?!\s*none\b)/i.exec(clean);
  if (bd) {
    out.push({
      level: 'error',
      code: 'exec_webkit_unsupported',
      line: baseLine + lineAtOffset(clean, bd.index) - 1,
      message: `CSS "${bd[1]}" is unsupported in headless WebKit alpha capture and will differ in export.`,
      fix: 'Replace backdrop-filter with a semi-transparent surface color or subtle border.',
    });
  }
  const blend = /(?:^|[\s;{])mix-blend-mode\s*:(?!\s*normal\b)/i.exec(clean);
  if (blend) {
    out.push({
      level: 'error',
      code: 'exec_webkit_unsupported',
      line: baseLine + lineAtOffset(clean, blend.index) - 1,
      message: 'CSS "mix-blend-mode" is unsupported on motion overlay tracks during export capture.',
      fix: 'Use opacity and explicit brand colors instead of mix-blend-mode.',
    });
  }
}

export function checkWebkitUnsupportedRule(scanned: ScannedMotionHtml, out: MotionFinding[]): void {
  for (const tag of scanned.tags) {
    if (tag.name === 'video' || tag.name === 'audio') {
      out.push({
        level: 'error',
        code: 'exec_webkit_unsupported',
        line: tag.line,
        message: `Media element <${tag.name}> is not supported inside a motion fragment.`,
        fix: `Place ${tag.name} assets as clips on timeline video or audio tracks instead.`,
      });
    }
    for (const attr of tag.attrs) {
      if (attr.name === 'style') checkCssWebkit(attr.value, attr.line, out);
    }
  }
  for (const s of scanned.styles) checkCssWebkit(s.content, s.line, out);
  for (const sc of scanned.scripts) {
    const glHit = /\.getContext\s*\(\s*(['"`])(?:webgl2?|experimental-webgl|webgpu)\1|\bnavigator\s*\.\s*gpu\b/i.exec(sc.content);
    if (glHit) {
      out.push({
        level: 'error',
        code: 'exec_webkit_unsupported',
        line: sc.line + lineAtOffset(sc.content, glHit.index) - 1,
        message: 'WebGL and WebGPU contexts are not supported in motion fragments.',
        fix: 'Use 2D canvas with ExecKit.canvasLoop(), inline SVG, or HTML/CSS transforms.',
      });
    }
  }
}

export function checkNoNetworkRule(scanned: ScannedMotionHtml, out: MotionFinding[]): void {
  for (const tag of scanned.tags) {
    for (const attr of tag.attrs) {
      if (attr.name === 'style') {
        for (const u of extractCssUrls(attr.value)) {
          if (EXTERNAL_RE.test(normalizeUrlForSchemeCheck(u))) {
            out.push({
              level: 'error',
              code: 'exec_no_network',
              line: attr.line,
              message: `Remote URL "${u.slice(0, 60)}" in inline style is not allowed.`,
              fix: 'Pass assets through declared image or font parameters.',
            });
          }
        }
      } else if (['src', 'srcset', 'imagesrcset', 'href', 'xlink:href', 'poster', 'data', 'values'].includes(attr.name)) {
        for (const candidate of extractAttrUrls(attr.name, attr.value)) {
          if (EXTERNAL_RE.test(normalizeUrlForSchemeCheck(candidate))) {
            out.push({
              level: 'error',
              code: 'exec_no_network',
              line: attr.line,
              message: `Remote URL in ${attr.rawName}="${candidate.slice(0, 60)}" is not allowed.`,
              fix: 'Remove remote URLs and read local assets via ExecKit.param().',
            });
          }
        }
      }
    }
  }
  for (const s of scanned.styles) {
    const clean = decodeCssEscapes(s.content.replace(/\/\*[\s\S]*?\*\//g, ''));
    const imp = /@import\b/i.exec(clean);
    if (imp) {
      out.push({
        level: 'error',
        code: 'exec_no_network',
        line: s.line + lineAtOffset(clean, imp.index) - 1,
        message: 'CSS @import is not allowed in offline motion fragments.',
        fix: 'Use var(--brand-font, Inter) or a declared font parameter.',
      });
    }
    for (const u of extractCssUrls(s.content)) {
      if (EXTERNAL_RE.test(normalizeUrlForSchemeCheck(u))) {
        out.push({
          level: 'error',
          code: 'exec_no_network',
          line: s.line,
          message: `Remote CSS url("${u.slice(0, 60)}") is not allowed.`,
          fix: 'Reference local #svgId defs or declared asset parameters.',
        });
      }
    }
  }
  const netCodeRe = /(?<![.\w$])fetch\s*\(|\.\s*fetch\s*\(|\b(?:XMLHttpRequest|WebSocket|EventSource|(?:webkit)?RTCPeerConnection|RTCDataChannel|Worker|SharedWorker)\b|\bsendBeacon\s*\(|(?<![.\w$])import\s*\(/;
  for (const sc of scanned.scripts) {
    const { stripped, literals } = stripJsCommentsAndStrings(sc.content);
    const codeHit = netCodeRe.exec(stripped);
    if (codeHit) {
      out.push({
        level: 'error',
        code: 'exec_no_network',
        line: sc.line + lineAtOffset(stripped, codeHit.index) - 1,
        message: `Network or dynamic loader call "${codeHit[0].trim()}" is not allowed.`,
        fix: 'Keep motion scripts offline and pass inputs via ExecKit.param().',
      });
    }
    for (const lit of literals) {
      if (/^(?:https?:|wss?:)\/\//i.test(lit.text.trim())) {
        out.push({
          level: 'error',
          code: 'exec_no_network',
          line: sc.line + lineAtOffset(sc.content, lit.offset) - 1,
          message: `Remote URL literal "${lit.text.slice(0, 60)}" is not allowed in motion scripts.`,
          fix: 'Remove remote URLs and read asset references from ExecKit.param().',
        });
      }
    }
  }
}

const NONDET_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly msg: string; readonly fix: string }> = [
  { re: /\bMath\s*\.\s*random\s*\(/, msg: 'Math.random() makes frame seeking non-deterministic.', fix: 'Use ExecKit.rng(seed) for repeatable pseudo-random values.' },
  { re: /\bDate\s*\.\s*now\s*\(|\bnew\s+Date\s*\(\s*\)/, msg: 'Wall-clock Date APIs break deterministic frame capture.', fix: 'Drive all visual state from gsap.timeline({ paused: true }).' },
  { re: /\bperformance\s*\.\s*now\s*\(/, msg: 'performance.now() breaks deterministic frame capture.', fix: 'Drive animation progress from the paused GSAP timeline.' },
  { re: /\b(?:setTimeout|setInterval|requestAnimationFrame)\s*\(/, msg: 'Timers and requestAnimationFrame run outside timeline seek control.', fix: 'Schedule callbacks or tweens on gsap.timeline({ paused: true }) or ExecKit.canvasLoop().' },
  { re: /\.\s*play\s*\(\s*\)/, msg: 'Calling .play() starts an uncontrolled clock on the motion timeline.', fix: 'Keep gsap.timeline({ paused: true }) paused so the host controls time.' },
  { re: /\brepeat\s*:\s*-1\b|\.\s*repeat\s*\(\s*-1\s*\)/, msg: 'Infinite repeat (-1) prevents bounded timeline scrubbing.', fix: 'Use a finite repeat count fitting within the clip duration.' },
];

export function checkNondeterministicRule(scanned: ScannedMotionHtml, out: MotionFinding[]): void {
  for (const sc of scanned.scripts) {
    const { stripped } = stripJsCommentsAndStrings(sc.content);
    for (const rule of NONDET_PATTERNS) {
      const hit = rule.re.exec(stripped);
      if (hit) {
        out.push({
          level: 'error',
          code: 'exec_nondeterministic',
          line: sc.line + lineAtOffset(stripped, hit.index) - 1,
          message: rule.msg,
          fix: rule.fix,
        });
      }
    }
  }
}

export function checkTimelineMissingRule(scanned: ScannedMotionHtml, out: MotionFinding[]): void {
  const registered = scanned.scripts.some((sc) => {
    const { stripped } = stripJsCommentsAndStrings(sc.content);
    return /\b__timelines\s*\[[^\]]+\]\s*=/.test(stripped);
  });
  if (!registered) {
    out.push({
      level: 'error',
      code: 'exec_timeline_missing',
      line: scanned.scripts[0]?.line ?? 1,
      message: 'Motion fragment does not register its timeline on window.__timelines["$ID"].',
      fix: 'Create const tl = gsap.timeline({ paused: true }) and assign window.__timelines["$ID"] = tl;',
    });
  }
}

export { MAX_MOTION_HTML_BYTES, scanMotionHtml };
