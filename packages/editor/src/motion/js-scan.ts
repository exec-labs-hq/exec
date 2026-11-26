export function stripJsCommentsAndStrings(code: string): {
  stripped: string;
  literals: Array<{ text: string; offset: number }>;
} {
  const literals: Array<{ text: string; offset: number }> = [];
  const templateStack: Array<{ braceDepth: number }> = [];
  let out = '';
  let i = 0;

  function consumeTemplateChunk(openOffset: number): void {
    let text = '';
    const start = openOffset;
    while (i < code.length) {
      const c = code[i]!;
      if (c === '\\' && i + 1 < code.length) {
        text += code.slice(i, i + 2);
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '$' && code[i + 1] === '{' && templateStack.length < 64) {
        literals.push({ text, offset: start });
        out += '  ';
        i += 2;
        templateStack.push({ braceDepth: 0 });
        return;
      }
      if (c === '`') {
        literals.push({ text, offset: start });
        out += ' ';
        i += 1;
        return;
      }
      text += c;
      out += c === '\n' ? '\n' : ' ';
      i += 1;
    }
    literals.push({ text, offset: start });
  }

  while (i < code.length) {
    const ch = code[i]!;
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
        out += code[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < code.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (templateStack.length > 0) {
      const top = templateStack[templateStack.length - 1]!;
      if (ch === '{') {
        top.braceDepth += 1;
        out += ch;
        i += 1;
        continue;
      }
      if (ch === '}') {
        if (top.braceDepth > 0) {
          top.braceDepth -= 1;
          out += ch;
          i += 1;
          continue;
        }
        templateStack.pop();
        out += ' ';
        i += 1;
        consumeTemplateChunk(i);
        continue;
      }
    }
    if (ch === '`') {
      const start = i;
      out += ' ';
      i += 1;
      consumeTemplateChunk(start);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      let text = '';
      out += ' ';
      i += 1;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === '\\' && i + 1 < code.length) {
          text += code.slice(i, i + 2);
          out += '  ';
          i += 2;
          continue;
        }
        text += code[i]!;
        out += code[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < code.length) {
        out += ' ';
        i += 1;
      }
      literals.push({ text, offset: start });
      continue;
    }
    out += ch;
    i += 1;
  }
  return { stripped: out, literals };
}
