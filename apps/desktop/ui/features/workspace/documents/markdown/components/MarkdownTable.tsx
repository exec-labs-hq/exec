import type { SyntaxNode } from '@lezer/common';
import type { ReactNode } from 'react';

export interface MarkdownTableRenderer {
  inline: (node: SyntaxNode) => ReactNode[];
  nextKey: () => string;
  text: (from: number, to: number) => string;
}

/** Renders GFM tables after inspecting their delimiter-row alignments. */
export function renderMarkdownTable(
  node: SyntaxNode,
  key: string,
  renderer: MarkdownTableRenderer,
): ReactNode {
  let alignments: Array<'left' | 'center' | 'right'> = [];
  for (let row = node.firstChild; row; row = row.nextSibling) {
    if (row.name !== 'TableDelimiter') continue;
    alignments = renderer.text(row.from, row.to)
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
        ? <th key={renderer.nextKey()} style={style}>{renderer.inline(cell)}</th>
        : <td key={renderer.nextKey()} style={style}>{renderer.inline(cell)}</td>);
      column += 1;
    }
    if (row.name === 'TableHeader') header.push(<tr key={renderer.nextKey()}>{cells}</tr>);
    else rows.push(<tr key={renderer.nextKey()}>{cells}</tr>);
  }

  return (
    <table key={key}>
      {header.length > 0 && <thead>{header}</thead>}
      <tbody>{rows}</tbody>
    </table>
  );
}
