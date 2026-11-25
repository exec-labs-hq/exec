export interface ExtractedTweenCall {
  readonly method: 'fromTo' | 'to' | 'set';
  readonly args: readonly unknown[];
}

export interface InlineTimelineSpec {
  readonly variablesByComp: Record<string, Record<string, string | number | boolean>>;
  readonly timelines: Record<string, readonly ExtractedTweenCall[]>;
  readonly motionScripts?: Record<string, string>;
}

const EXECUTABLE_INLINE_SCRIPT_RE =
  /<script\b(?![^>]*\bsrc\s*=)(?![^>]*\btype\s*=\s*(?:["']application\/json["']|application\/json(?=[>\s/])))[^>]*>([\s\S]*?)<\/script\s*>/gi;
const VARS_RE =
  /window\.__hfVariablesByComp\s*=\s*Object\.assign\(\{\},\s*window\.__hfVariablesByComp\s*\|\|\s*\{\},\s*(\{[\s\S]*?\})\);/g;
const TAGGED_MOTION_RE = /\/\*__exec_motion:(m_[A-Za-z0-9_-]+)__\*\/([\s\S]*?)\/\*__exec_motion_end__\*\//g;
const IIFE_RE = /\(function\s*\(\)\s*\{([\s\S]*?)\}\)\(\);/g;
const LEGACY_HF_COMP_RE = /var\s+__hyperframes\s*=[\s\S]*?m\[("(?:[^"\\]|\\.)*")\][\s\S]*?\}\s*\);\s*([\s\S]*)$/;
const REG_RE = /window\.__timelines\[("(?:[^"\\]|\\.)*")\]\s*=\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*;/;

export function quoteUnquotedObjectKeys(expr: string): string {
  let out = '';
  let inString = false;
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < expr.length) { out += expr[i + 1]!; i += 2; continue; }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; i += 1; continue; }
    if (ch === '{' || ch === ',') {
      out += ch;
      i += 1;
      while (i < expr.length && /\s/.test(expr[i]!)) { out += expr[i]!; i += 1; }
      const keyMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)(\s*:)/.exec(expr.slice(i));
      if (keyMatch) { out += `"${keyMatch[1]}"${keyMatch[2]}`; i += keyMatch[0].length; }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractBlockCalls(body: string, varName: string): ExtractedTweenCall[] {
  const callRe = new RegExp(`\\b${varName.replace(/\$/g, '\\$')}\\.(fromTo|to|set)\\(([\\s\\S]*?)\\);`, 'g');
  const calls: ExtractedTweenCall[] = [];
  let match: RegExpExecArray | null;
  while ((match = callRe.exec(body)) !== null) {
    try {
      const args = JSON.parse(`[${quoteUnquotedObjectKeys(match[2]!)}]`) as unknown[];
      calls.push({ method: match[1] as 'fromTo' | 'to' | 'set', args });
    } catch { /* ignore unrecognized statements */ }
  }
  return calls;
}

export function extractInlineTimelineSpec(compiledHtml: string): {
  readonly strippedHtml: string;
  readonly spec: InlineTimelineSpec;
} {
  const variablesByComp: Record<string, Record<string, string | number | boolean>> = {};
  const timelines: Record<string, ExtractedTweenCall[]> = {};
  const motionScripts: Record<string, string> = {};
  const unwrapped = compiledHtml.replace(/<template\b[^>]*>([\s\S]*?)<\/template>/gi, '$1');
  const strippedHtml = unwrapped.replace(EXECUTABLE_INLINE_SCRIPT_RE, (_tag, scriptBody: string) => {
    VARS_RE.lastIndex = 0;
    for (const vmMatch of scriptBody.matchAll(VARS_RE)) {
      try { Object.assign(variablesByComp, JSON.parse(vmMatch[1]!) as typeof variablesByComp); } catch { /* ignore */ }
    }
    const withoutTagged = scriptBody.replace(TAGGED_MOTION_RE, (_m, compId: string, code: string) => {
      const trimmed = code.trim();
      if (trimmed) motionScripts[compId] = motionScripts[compId] ? `${motionScripts[compId]};\n${trimmed}` : trimmed;
      return '';
    });
    IIFE_RE.lastIndex = 0;
    for (const blockMatch of withoutTagged.matchAll(IIFE_RE)) {
      const body = blockMatch[1]!;
      const legacy = LEGACY_HF_COMP_RE.exec(body);
      if (legacy) {
        const compId = JSON.parse(legacy[1]!) as string;
        const trimmed = legacy[2]!.replace(/(["'])\$ID\1/g, JSON.stringify(compId)).trim();
        if (trimmed) motionScripts[compId] = motionScripts[compId] ? `${motionScripts[compId]};\n${trimmed}` : trimmed;
        continue;
      }
      const reg = REG_RE.exec(body);
      if (reg) timelines[JSON.parse(reg[1]!) as string] = extractBlockCalls(body, reg[2]!);
    }
    return '';
  });
  return {
    strippedHtml,
    spec: { variablesByComp, timelines, ...(Object.keys(motionScripts).length > 0 ? { motionScripts } : {}) },
  };
}
