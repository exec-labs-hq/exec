/**
 * A Markdown document, rendered.
 *
 * Preview is a separate view rather than a styled editor. The editor's job is
 * to keep bytes and caret in agreement, and every step towards making it look
 * rendered - hiding markers, drawing bullets - trades that away and still
 * cannot lay out a table, because a table is a layout and not a marker. So the
 * two modes are two views of one file: this one renders, the other edits.
 *
 * The parser is the one the editor already uses, so the two agree about what
 * the document is. Nothing here is `dangerouslySetInnerHTML` and nothing takes
 * an HTML string: a Markdown file in a worktree is untrusted input, an agent
 * wrote the last version of it, and this renderer emits React elements only.
 * Raw HTML in the source is shown as the text it is.
 */
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { GFM, parser } from '@lezer/markdown';
import { EditorState } from '@codemirror/state';
import { markdown as markdownLanguage, markdownLanguage as markdownBase } from '@codemirror/lang-markdown';
import type { SyntaxNode, Tree } from '@lezer/common';
import { openExternalUrl } from '../../shared/ipc.js';
import {
  deriveStructure,
  EMPTY_STRUCTURE,
  HEADING_SCROLL_OFFSET,
  type CanvasStructure,
} from './canvas/index.js';

const markdown = parser.configure(GFM);

/**
 * The document's addressable structure, derived without an editor.
 *
 * Preview and the editor must agree about what section `s1/s2` is, or the plan
 * rail navigates to one thing while highlighting another. Rather than a second
 * implementation, this builds the same headless `EditorState` the editor would
 * have and asks the one function that already owns the answer.
 */
function structureOf(content: string): CanvasStructure {
  if (content.length === 0) return EMPTY_STRUCTURE;
  return deriveStructure(EditorState.create({
    doc: content,
    extensions: [markdownLanguage({ base: markdownBase, extensions: [GFM] })],
  }));
}

/** Move the viewport to a section without touching focus or selection. */
export interface PreviewApi {
  scrollToHeading: (address: string) => boolean;
}

/** Marker nodes: syntax that has already done its job by the time we render. */
const MARKS = new Set([
  'HeaderMark',
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
  'QuoteMark',
  'ListMark',
  'LinkMark',
  'TaskMarker',
  'CodeInfo',
  'URL',
  // Exec's own durable task identity. It is in the bytes on purpose and is
  // never something to read.
  'Comment',
]);

/** Only these schemes are ever handed to the operating system. */
function safeHref(url: string): string | null {
  const trimmed = url.trim().replace(/^<|>$/g, '');
  return /^(https?|mailto):/i.test(trimmed) ? trimmed : null;
}

class Renderer {
  private key = 0;
  private headingIndex = 0;

  constructor(
    private readonly doc: string,
    private readonly headings: CanvasStructure['headings'] = [],
  ) {}

  private text(from: number, to: number): string {
    return this.doc.slice(from, to);
  }

  private nextKey(): string {
    this.key += 1;
    return `n${this.key}`;
  }

  /**
   * Inline content of one container, with its marker children removed.
   *
   * Text between children is emitted as it is found, so nothing is lost: a
   * missing branch below degrades to the source text rather than to nothing.
   */
  private inline(node: SyntaxNode, from = node.from, to = node.to): ReactNode[] {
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
    switch (node.name) {
      case 'StrongEmphasis':
        return <strong key={key}>{this.inline(node)}</strong>;
      case 'Emphasis':
        return <em key={key}>{this.inline(node)}</em>;
      case 'Strikethrough':
        return <del key={key}>{this.inline(node)}</del>;
      case 'InlineCode': {
        const open = node.firstChild;
        const close = node.lastChild;
        const body = open && close && open !== close
          ? this.text(open.to, close.from)
          : this.text(node.from, node.to);
        return <code key={key}>{body}</code>;
      }
      case 'Escape':
        // `\*` is one escaped character, and the backslash is not part of it.
        return this.text(node.from + 1, node.to);
      case 'HardBreak':
        return <br key={key} />;
      case 'Image': {
        const url = node.getChild('URL');
        const alt = this.linkLabel(node);
        const source = url ? safeHref(this.text(url.from, url.to)) : null;
        // A relative path cannot be loaded from a worktree without a served
        // origin, so the alt text is the honest thing to show.
        return source
          ? <img key={key} src={source} alt={alt} />
          : <span key={key}>{alt}</span>;
      }
      case 'Link': {
        const url = node.getChild('URL');
        const href = url ? safeHref(this.text(url.from, url.to)) : null;
        // The label is only what lies between the first two `LinkMark`s.
        // Walking the whole node would render the target as a second link
        // inside the first one.
        const marks = this.linkMarks(node);
        const label = marks.length >= 2
          ? this.inline(node, marks[0]!.to, marks[1]!.from)
          : [this.text(node.from, node.to)];
        if (!href) return <span key={key}>{label}</span>;
        return (
          <a
            key={key}
            href={href}
            onClick={(event) => {
              // The document lives in a desktop window with no navigation. A
              // link that replaced it would strand the person with no way back.
              event.preventDefault();
              void openExternalUrl(href);
            }}
          >
            {label}
          </a>
        );
      }
      case 'Autolink':
      case 'URL': {
        const raw = this.text(node.from, node.to);
        const href = safeHref(raw);
        if (!href) return raw;
        return (
          <a
            key={key}
            href={href}
            onClick={(event) => {
              event.preventDefault();
              void openExternalUrl(href);
            }}
          >
            {raw.replace(/^<|>$/g, '')}
          </a>
        );
      }
      default:
        if (MARKS.has(node.name)) return null;
        // An unrecognised inline node still has text, and text is never wrong.
        return node.firstChild ? this.inline(node) : this.text(node.from, node.to);
    }
  }

  private linkMarks(node: SyntaxNode): SyntaxNode[] {
    const marks: SyntaxNode[] = [];
    for (let child: SyntaxNode | null = node.firstChild; child; child = child.nextSibling) {
      if (child.name === 'LinkMark') marks.push(child);
    }
    return marks;
  }

  /** The visible half of `[label](url)`, without its brackets. */
  private linkLabel(node: SyntaxNode): string {
    const marks = this.linkMarks(node);
    return marks.length >= 2 ? this.text(marks[0]!.to, marks[1]!.from) : '';
  }

  /** Block content of one container, skipping its markers. */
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
      // Addressed in document order, which is the order `deriveStructure` walks
      // in, so a section means the same thing here as it does in the editor.
      const address = this.headings[this.headingIndex]?.address;
      this.headingIndex += 1;
      // `HeaderMark` is a child, so the walk drops it; the space it left is
      // trimmed by the leading-whitespace skip below.
      return <Tag key={key} data-address={address}>{this.trimEdges(this.inline(node))}</Tag>;
    }
    switch (node.name) {
      case 'Paragraph':
        return <p key={key}>{this.inline(node)}</p>;
      case 'BulletList':
      case 'OrderedList': {
        const items = [];
        let tasks = false;
        for (let item = node.firstChild; item; item = item.nextSibling) {
          if (item.name !== 'ListItem') continue;
          const task = item.getChild('Task');
          if (task) tasks = true;
          items.push(this.listItem(item, task));
        }
        if (node.name === 'OrderedList') {
          const start = Number.parseInt(this.text(node.from, node.to), 10);
          return (
            <ol key={key} start={Number.isFinite(start) && start !== 1 ? start : undefined}>
              {items}
            </ol>
          );
        }
        return <ul key={key} className={tasks ? 'exec-doc-tasks' : undefined}>{items}</ul>;
      }
      case 'Blockquote':
        return <blockquote key={key}>{this.blocks(node)}</blockquote>;
      case 'HorizontalRule':
        return <hr key={key} />;
      case 'FencedCode':
      case 'CodeBlock': {
        const body = node.getChild('CodeText');
        return (
          <pre key={key}>
            <code>{body ? this.text(body.from, body.to) : ''}</code>
          </pre>
        );
      }
      case 'Table':
        return this.table(node, key);
      case 'Comment':
        return null;
      default:
        if (MARKS.has(node.name)) return null;
        return <p key={key}>{this.inline(node)}</p>;
    }
  }

  private listItem(item: SyntaxNode, task: SyntaxNode | null): ReactNode {
    const key = this.nextKey();
    if (!task) {
      const children = this.blocks(item);
      // A single paragraph is the common case, and wrapping it in a block
      // element would put a margin inside every list item.
      return <li key={key}>{this.unwrapSingleParagraph(item, children)}</li>;
    }
    const marker = task.getChild('TaskMarker');
    const checked = marker ? /x/i.test(this.text(marker.from, marker.to)) : false;
    return (
      <li key={key}>
        <span
          className="exec-doc-check"
          data-checked={checked}
          role="img"
          aria-label={checked ? 'Completed task' : 'Task not completed'}
        />
        <span>{this.trimEdges(this.inline(task, marker ? marker.to : task.from, task.to))}</span>
      </li>
    );
  }

  /** Inline content directly, when a list item holds exactly one paragraph. */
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

  private table(node: SyntaxNode, key: string): ReactNode {
    // `| --: | :-- |` is the only place alignment is stated, and it is a
    // delimiter rather than content, so it is read here and then dropped.
    // Read in its own pass, because the delimiter row comes after the header
    // it aligns: a single walk would lay out the header before knowing how.
    let alignments: Array<'left' | 'center' | 'right'> = [];
    for (let row = node.firstChild; row; row = row.nextSibling) {
      if (row.name !== 'TableDelimiter') continue;
      alignments = this.text(row.from, row.to)
        .split('|')
        .map((cell) => cell.trim())
        .filter((cell) => cell.length > 0)
        .map((cell) => cell.startsWith(':') && cell.endsWith(':')
          ? 'center'
          : cell.endsWith(':')
            ? 'right'
            : 'left');
      break;
    }
    const header: ReactNode[] = [];
    const rows: ReactNode[] = [];
    for (let row = node.firstChild; row; row = row.nextSibling) {
      if (row.name !== 'TableHeader' && row.name !== 'TableRow') continue;
      const cells: ReactNode[] = [];
      let column = 0;
      for (let cell = row.firstChild; cell; cell = cell.nextSibling) {
        if (cell.name !== 'TableCell') continue;
        const align = alignments[column] ?? 'left';
        const style = align === 'left' ? undefined : { textAlign: align };
        cells.push(row.name === 'TableHeader'
          ? <th key={this.nextKey()} style={style}>{this.inline(cell)}</th>
          : <td key={this.nextKey()} style={style}>{this.inline(cell)}</td>);
        column += 1;
      }
      if (row.name === 'TableHeader') header.push(<tr key={this.nextKey()}>{cells}</tr>);
      else rows.push(<tr key={this.nextKey()}>{cells}</tr>);
    }
    return (
      <table key={key}>
        {header.length > 0 && <thead>{header}</thead>}
        <tbody>{rows}</tbody>
      </table>
    );
  }

  /** Drop the whitespace a removed marker left at either end. */
  private trimEdges(nodes: ReactNode[]): ReactNode[] {
    const out = [...nodes];
    if (typeof out[0] === 'string') out[0] = out[0].replace(/^\s+/, '');
    const last = out.length - 1;
    if (typeof out[last] === 'string') out[last] = (out[last] as string).replace(/\s+$/, '');
    return out;
  }
}

export function MarkdownPreview({
  content,
  apiRef,
  onStructureChange,
  onActiveHeadingChange,
}: {
  content: string;
  apiRef?: { current: PreviewApi | null };
  /** Reported so an outline built for the editor stays true while reading. */
  onStructureChange?: (structure: CanvasStructure) => void;
  /** The section under the top of the viewport, for the same outline. */
  onActiveHeadingChange?: (address: string | null) => void;
}): React.JSX.Element {
  const hostRef = useRef<HTMLElement | null>(null);
  const structure = useMemo(() => structureOf(content), [content]);
  const body = useMemo(
    () => new Renderer(content, structure.headings).blocks(markdown.parse(content).topNode),
    [content, structure],
  );

  useEffect(() => onStructureChange?.(structure), [onStructureChange, structure]);

  const scrollToHeading = useCallback((address: string): boolean => {
    const target = hostRef.current?.querySelector(`[data-address="${CSS.escape(address)}"]`);
    if (!target) return false;
    const scroller = scrollParentOf(hostRef.current!);
    const delta = target.getBoundingClientRect().top
      - scroller.getBoundingClientRect().top
      - HEADING_SCROLL_OFFSET;
    scroller.scrollBy({
      top: delta,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    return true;
  }, []);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = { scrollToHeading };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, scrollToHeading]);

  /**
   * Which section is being read, from the headings themselves.
   *
   * Coalesced onto a frame because a scroll fires far more often than the
   * answer changes, and reported only on change so the rail is not re-rendered
   * for every pixel.
   */
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !onActiveHeadingChange) return;
    const scroller = scrollParentOf(host);
    let frame = 0;
    let last: string | null = null;
    const measure = (): void => {
      frame = 0;
      const line = scroller.getBoundingClientRect().top + HEADING_SCROLL_OFFSET;
      let current: string | null = null;
      for (const element of host.querySelectorAll<HTMLElement>('[data-address]')) {
        if (element.getBoundingClientRect().top > line) break;
        current = element.dataset.address ?? null;
      }
      if (current === last) return;
      last = current;
      onActiveHeadingChange(current);
    };
    const onScroll = (): void => {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    };
    measure();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      window.cancelAnimationFrame(frame);
    };
  }, [content, onActiveHeadingChange]);

  return (
    <article ref={hostRef} className="exec-doc" aria-label="Document preview">
      {body}
    </article>
  );
}

/** The nearest ancestor that scrolls, or the page. */
function scrollParentOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.body;
}
