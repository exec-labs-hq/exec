import { renderMathToHtml } from '../../canvas/blocks/katex.js';

export interface MarkdownMathProps {
  value: string;
  display: 'inline' | 'block';
  chemical?: boolean;
}

/**
 * Synchronous KaTeX + mhchem renderer for inline (`$...$`, `\ce{...}`) and
 * block (`$$...$$`, ```math, ```chem) mathematical and chemical formulas.
 */
export function MarkdownMath({
  value,
  display,
  chemical = false,
}: MarkdownMathProps): React.JSX.Element {
  const outcome = renderMathToHtml(value, {
    displayMode: display === 'block',
    chemical,
  });
  const kind = chemical || value.includes('\\ce{') || value.includes('\\pu{') ? 'chem' : 'math';

  if (outcome.kind === 'html') {
    if (display === 'block') {
      return (
        <div
          className="exec-doc-math-block"
          data-math-kind={kind}
          role="math"
          aria-label={value.trim()}
          dangerouslySetInnerHTML={{ __html: outcome.html }}
        />
      );
    }
    return (
      <span
        className="exec-doc-math-inline"
        data-math-kind={kind}
        role="math"
        aria-label={value.trim()}
        dangerouslySetInnerHTML={{ __html: outcome.html }}
      />
    );
  }

  if (display === 'block') {
    return (
      <div
        className="exec-doc-math-block exec-doc-math-error"
        data-math-kind={kind}
        role="math"
        aria-label={value.trim()}
        title={outcome.message}
      >
        <code>{value}</code>
      </div>
    );
  }

  return (
    <span
      className="exec-doc-math-inline exec-doc-math-error"
      data-math-kind={kind}
      role="math"
      aria-label={value.trim()}
      title={outcome.message}
    >
      <code>{value}</code>
    </span>
  );
}
