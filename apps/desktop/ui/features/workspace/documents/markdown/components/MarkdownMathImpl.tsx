import { renderMathToHtml } from '../../canvas/blocks/katex.js';
import { classifyMathKind, type MarkdownMathProps } from './MarkdownMath.js';

export interface MarkdownMathImplProps extends MarkdownMathProps {
  kind?: 'math' | 'chem';
}

export default function MarkdownMathImpl({
  value,
  display,
  chemical = false,
  kind: providedKind,
}: MarkdownMathImplProps): React.JSX.Element {
  const outcome = renderMathToHtml(value, {
    displayMode: display === 'block',
    chemical,
  });
  const kind = providedKind ?? classifyMathKind(value, chemical);
  const label = value.trim();

  if (outcome.kind === 'html') {
    if (display === 'block') {
      return (
        <div
          className="exec-doc-math-block"
          data-math-kind={kind}
          role="math"
          aria-label={label}
          dangerouslySetInnerHTML={{ __html: outcome.html }}
        />
      );
    }
    return (
      <span
        className="exec-doc-math-inline"
        data-math-kind={kind}
        role="math"
        aria-label={label}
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
        aria-label={label}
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
      aria-label={label}
      title={outcome.message}
    >
      <code>{value}</code>
    </span>
  );
}
