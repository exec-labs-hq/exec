import type { Monaco } from '@monaco-editor/react';

export const EXEC_MONACO_THEME = 'exec-workspace';

/** Reads a resolved CSS color from the document and returns it as #rrggbb. */
function resolvedColor(variable: string, fallback: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${variable}, ${fallback})`;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!channels || channels.length < 3) return fallback;
  const [r = 0, g = 0, b = 0] = channels;
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

interface CursorPalette {
  base: 'vs-dark' | 'vs';
  background: string;
  foreground: string;
  cursor: string;
  lineNumber: string;
  lineNumberActive: string;
  lineHighlight: string;
  selection: string;
  inactiveSelection: string;
  indentGuide: string;
  indentGuideActive: string;
  bracketMatchBg: string;
  bracketMatchBorder: string;
  findMatch: string;
  findMatchHighlight: string;
  comment: string;
  keyword: string;
  control: string;
  string: string;
  number: string;
  type: string;
  functionName: string;
  variable: string;
  constant: string;
  regexp: string;
  tag: string;
  attributeName: string;
  attributeValue: string;
  delimiter: string;
  operator: string;
  insertedLine: string;
  removedLine: string;
  insertedText: string;
  removedText: string;
}

/** Cursor Dark - VS Code Dark Modern palette. */
const CURSOR_DARK: CursorPalette = {
  base: 'vs-dark', background: '#1e1e1e', foreground: '#d4d4d4', cursor: '#aeafad', lineNumber: '#6e7681', lineNumberActive: '#cccccc', lineHighlight: '#ffffff0a', selection: '#264f78', inactiveSelection: '#3a3d41', indentGuide: '#404040', indentGuideActive: '#707070', bracketMatchBg: '#0064001a', bracketMatchBorder: '#888888', findMatch: '#515c6a', findMatchHighlight: '#ea5c0055', comment: '6a9955', keyword: '569cd6', control: 'c586c0', string: 'ce9178', number: 'b5cea8', type: '4ec9b0', functionName: 'dcdcaa', variable: '9cdcfe', constant: '4fc1ff', regexp: 'd16969', tag: '569cd6', attributeName: '9cdcfe', attributeValue: 'ce9178', delimiter: 'd4d4d4', operator: 'd4d4d4', insertedLine: '#1e4620', removedLine: '#4b1818', insertedText: '#2ea04326', removedText: '#f8514926',
};

/** Cursor Light - VS Code Light Modern palette. */
const CURSOR_LIGHT: CursorPalette = {
  base: 'vs', background: '#ffffff', foreground: '#3b3b3b', cursor: '#000000', lineNumber: '#6e7681', lineNumberActive: '#171184', lineHighlight: '#00000008', selection: '#add6ff', inactiveSelection: '#e5ebf1', indentGuide: '#d3d3d3', indentGuideActive: '#939393', bracketMatchBg: '#0064001a', bracketMatchBorder: '#b9b9b9', findMatch: '#a8ac94', findMatchHighlight: '#ea5c0055', comment: '008000', keyword: '0000ff', control: 'af00db', string: 'a31515', number: '098658', type: '267f99', functionName: '795e26', variable: '001080', constant: '0070c1', regexp: '811f3f', tag: '800000', attributeName: 'e50000', attributeValue: '0451a5', delimiter: '3b3b3b', operator: '000000', insertedLine: '#e6ffed', removedLine: '#ffeef0', insertedText: '#2ea04326', removedText: '#f8514926',
};

/** Rebuilds the Monaco theme from the active app color mode. */
export function defineExecMonacoTheme(monaco: Monaco): void {
  const palette = document.documentElement.dataset.theme !== 'light' ? CURSOR_DARK : CURSOR_LIGHT;
  const background = resolvedColor('--background', palette.background);
  monaco.editor.defineTheme(EXEC_MONACO_THEME, {
    base: palette.base,
    inherit: true,
    rules: [
      { token: '', foreground: palette.foreground.slice(1), background: background.slice(1) },
      { token: 'comment', foreground: palette.comment, fontStyle: 'italic' }, { token: 'keyword', foreground: palette.keyword }, { token: 'keyword.control', foreground: palette.control }, { token: 'string', foreground: palette.string }, { token: 'string.escape', foreground: palette.regexp }, { token: 'number', foreground: palette.number }, { token: 'regexp', foreground: palette.regexp }, { token: 'type', foreground: palette.type }, { token: 'type.identifier', foreground: palette.type }, { token: 'identifier', foreground: palette.variable }, { token: 'function', foreground: palette.functionName }, { token: 'constant', foreground: palette.constant }, { token: 'operator', foreground: palette.operator }, { token: 'delimiter', foreground: palette.delimiter }, { token: 'delimiter.bracket', foreground: palette.delimiter }, { token: 'tag', foreground: palette.tag }, { token: 'metatag', foreground: palette.tag }, { token: 'attribute.name', foreground: palette.attributeName }, { token: 'attribute.value', foreground: palette.attributeValue },
    ],
    colors: {
      'editor.background': background, 'editor.foreground': palette.foreground, 'editorCursor.foreground': palette.cursor, 'editorLineNumber.foreground': palette.lineNumber, 'editorLineNumber.activeForeground': palette.lineNumberActive, 'editor.lineHighlightBackground': palette.lineHighlight, 'editor.selectionBackground': palette.selection, 'editor.inactiveSelectionBackground': palette.inactiveSelection, 'editorBracketMatch.background': palette.bracketMatchBg, 'editorBracketMatch.border': palette.bracketMatchBorder, 'editor.findMatchBackground': palette.findMatch, 'editor.findMatchHighlightBackground': palette.findMatchHighlight, 'editorGutter.background': background, 'editorIndentGuide.background1': palette.indentGuide, 'editorIndentGuide.activeBackground1': palette.indentGuideActive, 'diffEditor.insertedLineBackground': palette.insertedLine, 'diffEditor.removedLineBackground': palette.removedLine, 'diffEditor.insertedTextBackground': palette.insertedText, 'diffEditor.removedTextBackground': palette.removedText,
    },
  });
}
