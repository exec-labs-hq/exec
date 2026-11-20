export interface ExtractedTweenCall {
  readonly method: 'fromTo' | 'to' | 'set';
  readonly args: readonly unknown[];
}

export interface InlineTimelineSpec {
  readonly variablesByComp: Record<string, Record<string, string | number | boolean>>;
  readonly timelines: Record<string, readonly ExtractedTweenCall[]>;
}

const EXECUTABLE_INLINE_SCRIPT_RE =
  /<script(?![^>]*\bsrc=)(?![^>]*\btype=["']application\/json["'])[^>]*>([\s\S]*?)<\/script>/gi;
const VARS_RE =
  /window\.__hfVariablesByComp\s*=\s*Object\.assign\(\{\},\s*window\.__hfVariablesByComp\s*\|\|\s*\{\},\s*(\{[\s\S]*?\})\);/g;
const IIFE_RE = /\(function\s*\(\)\s*\{([\s\S]*?)\}\)\(\);/g;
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
  const strippedHtml = compiledHtml.replace(EXECUTABLE_INLINE_SCRIPT_RE, (_tag, scriptBody: string) => {
    let vmMatch: RegExpExecArray | null;
    VARS_RE.lastIndex = 0;
    while ((vmMatch = VARS_RE.exec(scriptBody)) !== null) {
      try { Object.assign(variablesByComp, JSON.parse(vmMatch[1]!) as typeof variablesByComp); } catch { /* ignore */ }
    }
    let blockMatch: RegExpExecArray | null;
    IIFE_RE.lastIndex = 0;
    while ((blockMatch = IIFE_RE.exec(scriptBody)) !== null) {
      const reg = REG_RE.exec(blockMatch[1]!);
      if (reg) timelines[JSON.parse(reg[1]!) as string] = extractBlockCalls(blockMatch[1]!, reg[2]!);
    }
    return '';
  });
  return { strippedHtml, spec: { variablesByComp, timelines } };
}
