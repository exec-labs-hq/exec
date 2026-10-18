import type { SyntaxNode, Tree } from '@lezer/common';
import type { ReactNode } from 'react';

import { MarkdownMath } from './MarkdownMath.js';

export interface MarkdownExtensionHost {
  text(from: number, to: number): string;
  nextKey(): string;
  inline(node: SyntaxNode, from?: number, to?: number): ReactNode[];
  blocks(node: SyntaxNode | Tree): ReactNode[];
}

const CALLOUT_LABELS: Readonly<Record<string, string>> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

const CALLOUT_PREFIX = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\r?\n|[ \t]+|$)/i;

export function extractMathContent(
  host: MarkdownExtensionHost,
  node: SyntaxNode,
  defaultDisplay: 'inline' | 'block',
): { expr: string; display: 'inline' | 'block' } {
  const marks: SyntaxNode[] = [];
  for (let child: SyntaxNode | null = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'MathMark') marks.push(child);
  }
  if (marks.length >= 2) {
    const openMark = host.text(marks[0]!.from, marks[0]!.to);
    const display = openMark === '$$' || openMark === '\\[' ? 'block' : defaultDisplay;
    return {
      expr: host.text(marks[0]!.to, marks[marks.length - 1]!.from),
      display,
    };
  }
  return {
    expr: host.text(node.from, node.to),
    display: defaultDisplay,
  };
}

export function renderExtendedInlineNode(
  node: SyntaxNode,
  key: string,
  host: MarkdownExtensionHost,
): ReactNode | undefined {
  switch (node.name) {
    case 'InlineMath': {
      const { expr, display } = extractMathContent(host, node, 'inline');
      return <MarkdownMath key={key} value={expr} display={display} />;
    }
    case 'Superscript':
      return <sup key={key}>{host.inline(node)}</sup>;
    case 'Subscript':
      return <sub key={key}>{host.inline(node)}</sub>;
    case 'Highlight':
      return <mark key={key} className="exec-doc-mark">{host.inline(node)}</mark>;
    case 'Kbd':
      return <kbd key={key} className="exec-doc-kbd">{host.inline(node)}</kbd>;
    case 'FootnoteRef': {
      const open = node.firstChild;
      const close = node.lastChild;
      const id = open && close && open !== close
        ? host.text(open.to, close.from)
        : host.text(node.from, node.to);
      return (
        <sup key={key} className="exec-doc-footnote-ref" data-footnote-ref={id}>
          [{id}]
        </sup>
      );
    }
    default:
      return undefined;
  }
}

export function renderBlockquoteOrCallout(
  node: SyntaxNode,
  key: string,
  host: MarkdownExtensionHost,
): ReactNode {
  const firstParagraph = node.getChild('Paragraph');
  if (firstParagraph) {
    let contentStart = firstParagraph.from;
    for (let c = firstParagraph.firstChild; c; c = c.nextSibling) {
      if (c.name === 'QuoteMark') contentStart = c.to;
      else break;
    }
    const rawFirst = host.text(contentStart, firstParagraph.to);
    const match = CALLOUT_PREFIX.exec(rawFirst);
    if (match) {
      const kind = match[1]!.toLowerCase();
      const label = CALLOUT_LABELS[kind] ?? match[1]!;
      const bodyStart = contentStart + match[0].length;
      const remainingFirst = bodyStart < firstParagraph.to
        ? <p key={host.nextKey()}>{host.inline(firstParagraph, bodyStart, firstParagraph.to)}</p>
        : null;
      const otherBlocks: ReactNode[] = [];
      for (let child = firstParagraph.nextSibling; child; child = child.nextSibling) {
        if (child.name === 'QuoteMark') continue;
        otherBlocks.push(...host.blocks({ firstChild: child } as unknown as SyntaxNode));
        break;
      }
      return (
        <blockquote key={key} className="exec-doc-callout" data-callout={kind}>
          <div className="exec-doc-callout-title">{label}</div>
          {remainingFirst}
          {otherBlocks}
        </blockquote>
      );
    }
  }
  return <blockquote key={key}>{host.blocks(node)}</blockquote>;
}
