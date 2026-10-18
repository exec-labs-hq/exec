import type { SyntaxNode, Tree } from '@lezer/common';
import type { MouseEvent, ReactNode } from 'react';

import { openExternalUrl } from '../../../../../platform/tauri/window.js';
import type { CanvasStructure } from '../../canvas/public.js';
import { MARKS, markdownTree, safeMarkdownHref } from '../model/markdown.js';
import '../../canvas/blocks/katex.js';
import { modalityFor } from '../../canvas/blocks/registry.js';
import { MarkdownCodeBlock } from './MarkdownCodeBlock.js';
import { MarkdownDiagram } from './MarkdownDiagram.js';
import {
  extractMathContent,
  renderBlockquoteOrCallout,
  renderExtendedInlineNode,
} from './MarkdownExtensions.js';
import { renderMarkdownList } from './MarkdownList.js';
import { MarkdownMath } from './MarkdownMath.js';
import { renderMarkdownTable } from './MarkdownTable.js';

class MarkdownRenderer {
  private key = 0;
  private headingIndex = 0;

  constructor(
    private readonly documentText: string,
    private readonly headings: CanvasStructure['headings'] = [],
    private readonly interactive = true,
    private readonly onOpenLink: (href: string) => void = (href) => { void openExternalUrl(href); },
    private readonly onChange?: (content: string) => void,
  ) {}

  text(from: number, to: number): string {
    return this.documentText.slice(from, to);
  }

  nextKey(): string {
    this.key += 1;
    return `n${this.key}`;
  }

  inline(node: SyntaxNode, from = node.from, to = node.to): ReactNode[] {
    const out: ReactNode[] = [];
    let cursor = from;
    for (let child: SyntaxNode | null = node.firstChild; child; child = child.nextSibling) {
      if (child.from >= to) break;
      if (child.to <= from) continue;
      if (child.from > cursor) out.push(this.text(cursor, child.from));
      const rendered = this.inlineNode(child);
      if (rendered !== null) out.push(rendered);
      cursor = child.to;
    }
    if (cursor < to) out.push(this.text(cursor, to));
    return out;
  }

  private inlineNode(node: SyntaxNode): ReactNode {
    const key = this.nextKey();
    const extended = renderExtendedInlineNode(node, key, this);
    if (extended !== undefined) return extended;
    switch (node.name) {
      case 'StrongEmphasis': return <strong key={key}>{this.inline(node)}</strong>;
      case 'Emphasis': return <em key={key}>{this.inline(node)}</em>;
      case 'Strikethrough': return <del key={key}>{this.inline(node)}</del>;
      case 'InlineCode': {
        const open = node.firstChild;
        const close = node.lastChild;
        const body = open && close && open !== close
          ? this.text(open.to, close.from)
          : this.text(node.from, node.to);
        return <code key={key}>{body}</code>;
      }
      case 'Escape': return this.text(node.from + 1, node.to);
      case 'HardBreak': return <br key={key} />;
      case 'Image': {
        const url = node.getChild('URL');
        const alt = this.linkLabel(node);
        const source = this.interactive && url ? safeMarkdownHref(this.text(url.from, url.to)) : null;
        return source ? <img key={key} src={source} alt={alt} /> : <span key={key}>{alt}</span>;
      }
      case 'Link': return this.link(node, key);
      case 'Autolink':
      case 'URL': return this.autoLink(node, key);
      default:
        if (MARKS.has(node.name)) return null;
        return node.firstChild ? this.inline(node) : this.text(node.from, node.to);
    }
  }

  private link(node: SyntaxNode, key: string): ReactNode {
    const url = node.getChild('URL');
    const href = this.interactive && url ? safeMarkdownHref(this.text(url.from, url.to)) : null;
    const marks = this.linkMarks(node);
    const label = marks.length >= 2
      ? this.inline(node, marks[0]!.to, marks[1]!.from)
      : [this.text(node.from, node.to)];
    if (!href) return <span key={key}>{label}</span>;
    return <a key={key} href={href} onClick={preventNavigation(href, this.onOpenLink)}>{label}</a>;
  }

  private autoLink(node: SyntaxNode, key: string): ReactNode {
    const raw = this.text(node.from, node.to);
    if (!this.interactive) return <span key={key}>{raw.replace(/^<|>$/g, '')}</span>;
    const href = safeMarkdownHref(raw);
    if (!href) return raw;
    return <a key={key} href={href} onClick={preventNavigation(href, this.onOpenLink)}>{raw.replace(/^<|>$/g, '')}</a>;
  }

  private linkMarks(node: SyntaxNode): SyntaxNode[] {
    const marks: SyntaxNode[] = [];
    for (let child: SyntaxNode | null = node.firstChild; child; child = child.nextSibling) {
      if (child.name === 'LinkMark') marks.push(child);
    }
    return marks;
  }

  private linkLabel(node: SyntaxNode): string {
    const marks = this.linkMarks(node);
    return marks.length >= 2 ? this.text(marks[0]!.to, marks[1]!.from) : '';
  }

  blocks(node: SyntaxNode | Tree): ReactNode[] {
    const first = 'firstChild' in node ? node.firstChild : null;
    const out: ReactNode[] = [];
    for (let child = first; child; child = child.nextSibling) {
      const rendered = this.block(child);
      if (rendered !== null) out.push(rendered);
    }
    return out;
  }

  private block(node: SyntaxNode): ReactNode {
    const key = this.nextKey();
    const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name);
    if (heading) {
      const Tag = `h${heading[1]}` as 'h1';
      const address = this.headings[this.headingIndex]?.address;
      this.headingIndex += 1;
      return <Tag key={key} data-address={address}>{this.trimEdges(this.inline(node))}</Tag>;
    }
    switch (node.name) {
      case 'Paragraph': return <p key={key}>{this.inline(node)}</p>;
      case 'BulletList':
      case 'OrderedList': return renderMarkdownList(node, key, this);
      case 'Blockquote': return renderBlockquoteOrCallout(node, key, this);
      case 'HorizontalRule': return <hr key={key} />;
      case 'BlockMath': {
        const { expr } = extractMathContent(this, node, 'block');
        return <MarkdownMath key={key} value={expr} display="block" />;
      }
      case 'FencedCode':
      case 'CodeBlock': {
        let source = '';
        let firstBodyFrom: number | null = null;
        let lastBodyTo: number | null = null;
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.name === 'CodeText') {
            if (firstBodyFrom === null) firstBodyFrom = child.from;
            lastBodyTo = child.to;
            source += this.text(child.from, child.to);
          }
        }
        const infoNode = node.getChild('CodeInfo');
        const info = infoNode ? this.text(infoNode.from, infoNode.to) : '';
        const modality = modalityFor(info);
        if (firstBodyFrom !== null && lastBodyTo !== null && modality) {
          if (modality.id === 'math' || modality.id === 'chem') {
            return (
              <MarkdownMath
                key={key}
                value={source}
                display="block"
                chemical={modality.id === 'chem'}
              />
            );
          }
          const fenceText = this.text(node.from, node.to);
          const bodyFrom = firstBodyFrom;
          const bodyTo = lastBodyTo;
          const onSourceChange = this.onChange
            ? (nextFence: string) => {
                const isFullFence = /^\s*(?:>\s*)*(?:`{3,}|~{3,})/.test(nextFence);
                const updated = isFullFence
                  ? `${this.documentText.slice(0, node.from)}${nextFence}${this.documentText.slice(node.to)}`
                  : `${this.documentText.slice(0, bodyFrom)}${nextFence}${this.documentText.slice(bodyTo)}`;
                this.onChange?.(updated);
              }
            : undefined;
          return (
            <MarkdownDiagram
              key={key}
              info={info}
              source={source}
              fenceText={fenceText}
              onSourceChange={onSourceChange}
            />
          );
        }
        return <MarkdownCodeBlock key={key} info={info} source={source} />;
      }
      case 'Table': return renderMarkdownTable(node, key, this);
      case 'Comment': return null;
      default:
        if (MARKS.has(node.name)) return null;
        return <p key={key}>{this.inline(node)}</p>;
    }
  }

  listItem(item: SyntaxNode, task: SyntaxNode | null): ReactNode {
    const key = this.nextKey();
    if (!task) return <li key={key}>{this.unwrapSingleParagraph(item, this.blocks(item))}</li>;
    const marker = task.getChild('TaskMarker');
    const checked = marker ? /x/i.test(this.text(marker.from, marker.to)) : false;
    return (
      <li key={key}>
        <span className="exec-doc-check" data-checked={checked} role="img" aria-label={checked ? 'Completed task' : 'Task not completed'} />
        <span>{this.trimEdges(this.inline(task, marker ? marker.to : task.from, task.to))}</span>
      </li>
    );
  }

  private unwrapSingleParagraph(item: SyntaxNode, rendered: ReactNode[]): ReactNode {
    let paragraphs = 0;
    let others = 0;
    for (let child = item.firstChild; child; child = child.nextSibling) {
      if (child.name === 'Paragraph') paragraphs += 1;
      else if (!MARKS.has(child.name)) others += 1;
    }
    if (paragraphs === 1 && others === 0) {
      const only = item.getChild('Paragraph');
      if (only) return this.inline(only);
    }
    return rendered;
  }

  private trimEdges(nodes: ReactNode[]): ReactNode[] {
    const out = [...nodes];
    if (typeof out[0] === 'string') out[0] = out[0].replace(/^\s+/, '');
    const last = out.length - 1;
    if (typeof out[last] === 'string') out[last] = (out[last] as string).replace(/\s+$/, '');
    return out;
  }
}

/** Web pages open in Exec's browser through `open`; mail links always belong to the system. */
function preventNavigation(href: string, open: (href: string) => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (/^mailto:/i.test(href)) void openExternalUrl(href);
    else open(href);
  };
}

export function renderMarkdown(
  content: string,
  headings: CanvasStructure['headings'],
  onOpenLink?: (href: string) => void,
  onChange?: (content: string) => void,
): ReactNode[] {
  return new MarkdownRenderer(content, headings, true, onOpenLink, onChange).blocks(markdownTree(content));
}

/** Titles contain phrasing content only; links and images become inert text. */
export function renderMarkdownInline(content: string): ReactNode[] {
  return new MarkdownRenderer(content, [], false).inline(markdownTree(content));
}
