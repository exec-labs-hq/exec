const HEX_COLOR_ID_RE = /^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function rewriteStringLiteralContent(
  content: string,
  beforeCode: string,
  compId: string,
  idMap: ReadonlyMap<string, string>,
): string {
  if (/\bgetElementById\s*\(\s*$/.test(beforeCode)) {
    const mapped = idMap.get(content);
    if (mapped) return mapped;
    if (content === 'root') return compId;
    return content;
  }

  let next = idMap.has('root')
    ? content
    : content.replace(/#root(?![A-Za-z0-9_-])/g, `#${compId}`);
  const isValueContext = /:\s*$|ExecKit\s*\.\s*param\s*\([^)]*,\s*$/.test(beforeCode);
  for (const [origId, mappedId] of idMap) {
    if (next === `#${origId}` && HEX_COLOR_ID_RE.test(origId) && isValueContext) {
      continue;
    }
    const escapedOrig = origId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    next = next.replace(new RegExp(`#${escapedOrig}(?=[\\s>+~.:[\\]#),]|$)`, 'g'), `#${mappedId}`);
  }
  return next;
}

export function rewriteJsSelectors(
  script: string,
  compId: string,
  idMap: ReadonlyMap<string, string>,
): string {
  let out = '';
  let i = 0;
  while (i < script.length) {
    const ch = script[i]!;
    const next = script[i + 1];
    if (ch === '/' && next === '/') {
      const start = i;
      while (i < script.length && script[i] !== '\n') i += 1;
      out += script.slice(start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < script.length && !(script[i] === '*' && script[i + 1] === '/')) i += 1;
      if (i < script.length) i += 2;
      out += script.slice(start, i);
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const beforeCode = out.slice(Math.max(0, out.length - 80));
      let content = '';
      i += 1;
      while (i < script.length && script[i] !== quote) {
        if (script[i] === '\\' && i + 1 < script.length) {
          content += script.slice(i, i + 2);
          i += 2;
          continue;
        }
        content += script[i]!;
        i += 1;
      }
      const closeQuote = i < script.length ? script[i]! : '';
      if (i < script.length) i += 1;
      const rewritten = rewriteStringLiteralContent(content, beforeCode, compId, idMap);
      out += `${quote}${rewritten}${closeQuote}`;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}
