/** Inline split-pane CodeMirror editor and stream highlighter for Mermaid source. */
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { GFM, parser } from '@lezer/markdown';
import { canvasHighlight } from '../theme/highlight.js';

const fenceParser = parser.configure(GFM);

/** Extracts the Mermaid body from any CommonMark backtick/tilde/indented/quoted fence, or returns raw body text. */
export function extractMermaidBody(fenceOrBody: string): string {
  const unquoted = /^\s*>/m.test(fenceOrBody)
    ? fenceOrBody.replace(/^\s*>[ \t]?/gm, '')
    : fenceOrBody;
  const tree = fenceParser.parse(unquoted);
  let foundFence = false;
  let body = '';
  tree.iterate({
    enter: (node) => {
      if (node.name === 'FencedCode') {
        foundFence = true;
        return true;
      }
      if (foundFence && node.name === 'CodeText') {
        body += unquoted.slice(node.from, node.to);
      }
      return undefined;
    },
  });
  return foundFence ? body : fenceOrBody;
}

export const MERMAID_KEYWORDS = new Set<string>([
  'graph',
  'flowchart',
  'sequenceDiagram',
  'classDiagram',
  'stateDiagram',
  'stateDiagram-v2',
  'erDiagram',
  'gantt',
  'pie',
  'journey',
  'gitGraph',
  'mindmap',
  'timeline',
  'quadrantChart',
  'requirementDiagram',
  'xychart-beta',
  'xychart',
  'sankey-beta',
  'sankey',
  'block-beta',
  'block',
  'architecture-beta',
  'kanban',
  'C4Context',
  'C4Container',
  'C4Component',
  'C4Dynamic',
  'C4Deployment',
  'packet',
  'packet-beta',
  'radar-beta',
  'treemap',
  'treemap-beta',
  'swimlane-beta',
  'agentflow-beta',
  'railroad-beta',
  'treeView-beta',
  'cynefin-beta',
  'wardley-beta',
  'eventmodeling',
  'usecase-beta',
  'venn-beta',
  'ishikawa',
  'ishikawa-beta',
  'info',
  'TD',
  'TB',
  'BT',
  'RL',
  'LR',
  'subgraph',
  'end',
  'direction',
  'class',
  'classDef',
  'click',
  'style',
  'linkStyle',
  'participant',
  'actor',
  'note',
  'loop',
  'alt',
  'else',
  'opt',
  'par',
  'critical',
  'break',
  'rect',
  'over',
  'autonumber',
  'activate',
  'deactivate',
  'title',
  'dateFormat',
  'axisFormat',
  'section',
]);

const mermaidStreamLang = StreamLanguage.define<Record<string, never>>({
  name: 'mermaid',
  startState() {
    return {};
  },
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match('%%')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(/^"[^"]*"/)) return 'string';
    if (stream.match(/^(-->|---|-\.->|-\.-|==>|==|->|<-{1,2}|o--o?|x--x?)/)) return 'operator';
    if (stream.match(/^[{}[\]()|]/)) return 'punctuation';
    if (stream.match(/^[:;,]/)) return 'punctuation';
    if (stream.match(/^\d+(?:\.\d+)?/)) return 'number';
    if (stream.match(/^[A-Za-z_][\w-]*/)) {
      const current = stream.current();
      return MERMAID_KEYWORDS.has(current) ? 'keyword' : 'variableName';
    }
    stream.next();
    return null;
  },
});

const mermaidHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--color-primary)', fontWeight: '600' },
  { tag: tags.string, color: 'var(--color-agent)' },
  { tag: tags.number, color: 'var(--color-act)' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--color-muted-foreground)' },
  { tag: tags.comment, color: 'var(--color-muted-foreground)', fontStyle: 'italic' },
  { tag: tags.variableName, color: 'var(--color-foreground)' },
]);

export function createMermaidSourceEditor(
  panel: HTMLElement,
  initialSource: string,
  onChange: () => void,
): EditorView {
  const isFenced = /^\s*(?:>\s*)*(?:`{3,}|~{3,})/.test(initialSource);
  return new EditorView({
    parent: panel,
    state: EditorState.create({
      doc: initialSource,
      extensions: [
        lineNumbers(),
        isFenced
          ? markdown({
              extensions: [GFM],
              codeLanguages: () => mermaidStreamLang,
            })
          : mermaidStreamLang,
        syntaxHighlighting(canvasHighlight),
        syntaxHighlighting(mermaidHighlight),
        drawSelection(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        EditorView.theme({
          '&': { height: '100%', fontSize: '13px', color: 'var(--color-foreground)' },
          '.cm-scroller': {
            fontFamily: 'var(--font-mono-family)',
            lineHeight: '21px',
          },
          '.cm-gutters': {
            backgroundColor: 'transparent',
            borderRight: 'none',
            color: 'var(--color-muted-foreground)',
            fontFamily: 'var(--font-mono-family)',
            fontSize: '12px',
            paddingLeft: '6px',
          },
          '.cm-activeLineGutter': {
            backgroundColor: 'transparent',
            color: 'var(--color-foreground)',
          },
          '&.cm-focused': { outline: 'none' },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChange();
        }),
        EditorView.domEventHandlers({
          mousedown: (event) => {
            event.stopPropagation();
          },
          pointerdown: (event) => {
            event.stopPropagation();
          },
          keydown: (event) => {
            event.stopPropagation();
          },
        }),
      ],
    }),
  });
}
