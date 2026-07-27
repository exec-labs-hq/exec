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

/**
 * Cursor-style editor themes. Cursor ships VS Code's "Dark Modern" / "Light
 * Modern" as its defaults, so we reproduce those palettes here: `Cursor Dark`
 * for dark mode and `Cursor Light` for light mode. The palette is intentionally
 * self-contained (not derived from app CSS variables) so the editor reads as
 * the familiar Cursor/VS Code surface regardless of the surrounding chrome.
 */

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
  // Syntax tokens.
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
  // Diff.
  insertedLine: string;
  removedLine: string;
  insertedText: string;
  removedText: string;
}

/** Cursor Dark — VS Code "Dark Modern"/"Dark+" palette. */
const CURSOR_DARK: CursorPalette = {
  base: 'vs-dark',
  background: '#1e1e1e',
  foreground: '#d4d4d4',
  cursor: '#aeafad',
  lineNumber: '#6e7681',
  lineNumberActive: '#cccccc',
  lineHighlight: '#ffffff0a',
  selection: '#264f78',
  inactiveSelection: '#3a3d41',
  indentGuide: '#404040',
  indentGuideActive: '#707070',
  bracketMatchBg: '#0064001a',
  bracketMatchBorder: '#888888',
  findMatch: '#515c6a',
  findMatchHighlight: '#ea5c0055',
  comment: '6a9955',
  keyword: '569cd6',
  control: 'c586c0',
  string: 'ce9178',
  number: 'b5cea8',
  type: '4ec9b0',
  functionName: 'dcdcaa',
  variable: '9cdcfe',
  constant: '4fc1ff',
  regexp: 'd16969',
  tag: '569cd6',
  attributeName: '9cdcfe',
  attributeValue: 'ce9178',
  delimiter: 'd4d4d4',
  operator: 'd4d4d4',
  insertedLine: '#1e4620',
  removedLine: '#4b1818',
  insertedText: '#2ea04326',
  removedText: '#f8514926',
};

/** Cursor Light — VS Code "Light Modern"/"Light+" palette. */
const CURSOR_LIGHT: CursorPalette = {
  base: 'vs',
  background: '#ffffff',
  foreground: '#3b3b3b',
  cursor: '#000000',
  lineNumber: '#6e7681',
  lineNumberActive: '#171184',
  lineHighlight: '#00000008',
  selection: '#add6ff',
  inactiveSelection: '#e5ebf1',
  indentGuide: '#d3d3d3',
  indentGuideActive: '#939393',
  bracketMatchBg: '#0064001a',
  bracketMatchBorder: '#b9b9b9',
  findMatch: '#a8ac94',
  findMatchHighlight: '#ea5c0055',
  comment: '008000',
  keyword: '0000ff',
  control: 'af00db',
  string: 'a31515',
  number: '098658',
  type: '267f99',
  functionName: '795e26',
  variable: '001080',
  constant: '0070c1',
  regexp: '811f3f',
  tag: '800000',
  attributeName: 'e50000',
  attributeValue: '0451a5',
  delimiter: '3b3b3b',
  operator: '000000',
  insertedLine: '#e6ffed',
  removedLine: '#ffeef0',
  insertedText: '#2ea04326',
  removedText: '#f8514926',
};

/** Rebuilds the Monaco theme from the active app color mode. */
export function defineExecMonacoTheme(monaco: Monaco): void {
  const dark = document.documentElement.dataset.theme !== 'light';
  const p = dark ? CURSOR_DARK : CURSOR_LIGHT;
  // Blend the editor surface with the surrounding app chrome so there is no
  // shade seam, while keeping Cursor's syntax palette for the code itself.
  const background = resolvedColor('--background', p.background);

  monaco.editor.defineTheme(EXEC_MONACO_THEME, {
    base: p.base,
    inherit: true,
    rules: [
      { token: '', foreground: p.foreground.slice(1), background: background.slice(1) },
      { token: 'comment', foreground: p.comment, fontStyle: 'italic' },
      { token: 'keyword', foreground: p.keyword },
      { token: 'keyword.control', foreground: p.control },
      { token: 'string', foreground: p.string },
      { token: 'string.escape', foreground: p.regexp },
      { token: 'number', foreground: p.number },
      { token: 'regexp', foreground: p.regexp },
      { token: 'type', foreground: p.type },
      { token: 'type.identifier', foreground: p.type },
      { token: 'identifier', foreground: p.variable },
      { token: 'function', foreground: p.functionName },
      { token: 'constant', foreground: p.constant },
      { token: 'operator', foreground: p.operator },
      { token: 'delimiter', foreground: p.delimiter },
      { token: 'delimiter.bracket', foreground: p.delimiter },
      { token: 'tag', foreground: p.tag },
      { token: 'metatag', foreground: p.tag },
      { token: 'attribute.name', foreground: p.attributeName },
      { token: 'attribute.value', foreground: p.attributeValue },
    ],
    colors: {
      'editor.background': background,
      'editor.foreground': p.foreground,
      'editorCursor.foreground': p.cursor,
      'editorLineNumber.foreground': p.lineNumber,
      'editorLineNumber.activeForeground': p.lineNumberActive,
      'editor.lineHighlightBackground': p.lineHighlight,
      'editor.selectionBackground': p.selection,
      'editor.inactiveSelectionBackground': p.inactiveSelection,
      'editorBracketMatch.background': p.bracketMatchBg,
      'editorBracketMatch.border': p.bracketMatchBorder,
      'editor.findMatchBackground': p.findMatch,
      'editor.findMatchHighlightBackground': p.findMatchHighlight,
      'editorGutter.background': background,
      'editorIndentGuide.background1': p.indentGuide,
      'editorIndentGuide.activeBackground1': p.indentGuideActive,
      'diffEditor.insertedLineBackground': p.insertedLine,
      'diffEditor.removedLineBackground': p.removedLine,
      'diffEditor.insertedTextBackground': p.insertedText,
      'diffEditor.removedTextBackground': p.removedText,
    },
  });
}
