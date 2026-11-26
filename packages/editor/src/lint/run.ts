import type { ParamDef } from '../model/types.js';
import type { ScannedMotionHtml } from '../motion/html-scan.js';
import { extractExecKitParamCalls } from '../motion/params.js';
import { lineAtOffset, type MotionFinding } from '../motion/types.js';
import {
  checkNondeterministicRule,
  checkNoNetworkRule,
  checkSizeRule,
  checkTimelineMissingRule,
  checkWebkitUnsupportedRule,
  MAX_MOTION_HTML_BYTES,
  scanMotionHtml,
} from './rules.js';

export interface LintMotionContext {
  readonly paramDefs?: readonly ParamDef[];
  readonly durationSec?: number;
  readonly fps?: number;
  readonly maxBytes?: number;
}

function checkParamsRules(
  html: string,
  scanned: ScannedMotionHtml,
  paramDefs: readonly ParamDef[] | undefined,
  out: MotionFinding[],
): void {
  if (!paramDefs) return;
  const declared = new Set(paramDefs.map((d) => d.key));
  const used = new Set<string>();
  for (const call of extractExecKitParamCalls(html)) {
    used.add(call.key);
    if (!declared.has(call.key)) {
      out.push({
        level: 'error',
        code: 'exec_param_undeclared',
        line: call.line,
        message: `ExecKit.param("${call.key}") reads a parameter that is not declared in paramDefs.`,
        fix: `Add "${call.key}" to params_def / paramDefs or use one of the declared keys.`,
      });
    }
  }
  for (const tag of scanned.tags) {
    for (const attr of tag.attrs) {
      if (attr.name === 'data-var-text' || attr.name === 'data-var-color' || attr.name === 'data-exec-slot') {
        const k = attr.value.trim();
        if (k) used.add(k);
      }
    }
  }
  const cssVarRe = /var\(\s*--(?:p-)?([A-Za-z_][A-Za-z0-9_-]{0,63})\b/g;
  let vm: RegExpExecArray | null;
  while ((vm = cssVarRe.exec(html)) !== null) {
    if (vm[1]) used.add(vm[1]);
  }
  const scriptText = scanned.scripts.map((s) => s.content).join('\n');
  const hasGetVariables = /\bgetVariables\s*(?:\?\.\s*)?\(/.test(scriptText);
  for (const def of paramDefs) {
    if (hasGetVariables && !used.has(def.key)) {
      const esc = def.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:\\.|\\?\\.|\\b)${esc}\\b|\\[\\s*(['"\`])${esc}\\1\\s*\\]`).test(scriptText)) {
        used.add(def.key);
      }
    }
    if (!used.has(def.key)) {
      out.push({
        level: 'warn',
        code: 'exec_param_unused',
        message: `Declared parameter "${def.key}" is never read in the motion fragment.`,
        fix: `Read ExecKit.param("${def.key}") or var(--p-${def.key}) in the fragment, or remove "${def.key}" from paramDefs.`,
      });
    }
  }
}

function checkDurationOverrunRule(scanned: ScannedMotionHtml, durationSec: number | undefined, out: MotionFinding[]): void {
  if (durationSec === undefined || !(durationSec > 0)) return;
  const tweenRe = /\.\s*(?:to|from|fromTo)\s*\(\s*[^,]+,\s*(?:\{[^}]*\}\s*,\s*)?(\{[^}]*\})(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)/g;
  for (const sc of scanned.scripts) {
    let m: RegExpExecArray | null;
    tweenRe.lastIndex = 0;
    while ((m = tweenRe.exec(sc.content)) !== null) {
      const varsObj = m[1] ?? '';
      const durMatch = /\bduration\s*:\s*(\d+(?:\.\d+)?)/.exec(varsObj);
      const dur = durMatch ? Number(durMatch[1]) : 0.5;
      const start = m[2] !== undefined ? Number(m[2]) : 0;
      const end = start + dur;
      if (end > durationSec + 0.001) {
        out.push({
          level: 'warn',
          code: 'exec_duration_overrun',
          line: sc.line + lineAtOffset(sc.content, m.index) - 1,
          message: `Tween ends at ${end.toFixed(2)}s, past the clip duration of ${durationSec.toFixed(2)}s.`,
          fix: 'Shorten tween duration or start offset so animations finish slightly before the clip ends.',
        });
      }
    }
  }
}

function checkHostVisibilityRule(scanned: ScannedMotionHtml, out: MotionFinding[]): void {
  const hasInnerRoot = scanned.tags.some(
    (t) => t.depth > 1 && t.attrs.some((a) => a.name === 'id' && a.value.trim() === 'root'),
  );
  if (hasInnerRoot) return;
  const hostTweenRe = /\.\s*(?:to|from|fromTo|set)\s*\(\s*(['"`])#root\1\s*,\s*([\s\S]*?)\)/g;
  for (const sc of scanned.scripts) {
    let m: RegExpExecArray | null;
    hostTweenRe.lastIndex = 0;
    while ((m = hostTweenRe.exec(sc.content)) !== null) {
      if (/\b(?:display|visibility|autoAlpha)\s*:/.test(m[2] ?? '')) {
        out.push({
          level: 'error',
          code: 'exec_host_visibility',
          line: sc.line + lineAtOffset(sc.content, m.index) - 1,
          message: 'Do not tween display, visibility, or autoAlpha on #root; the host controls clip visibility.',
          fix: 'Animate opacity on child elements inside #root instead.',
        });
      }
    }
  }
}

export function lintMotionFragment(html: string, ctx: LintMotionContext = {}): MotionFinding[] {
  const findings: MotionFinding[] = [];
  const maxBytes = ctx.maxBytes ?? MAX_MOTION_HTML_BYTES;

  checkSizeRule(html, maxBytes, findings);
  if (findings.some((f) => f.code === 'exec_size')) {
    return findings;
  }

  const scanned = scanMotionHtml(html);
  checkWebkitUnsupportedRule(scanned, findings);
  checkNoNetworkRule(scanned, findings);
  checkNondeterministicRule(scanned, findings);
  checkTimelineMissingRule(scanned, findings);
  checkHostVisibilityRule(scanned, findings);
  checkParamsRules(html, scanned, ctx.paramDefs, findings);
  checkDurationOverrunRule(scanned, ctx.durationSec, findings);

  return findings;
}
