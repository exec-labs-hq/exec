import { LazySurfaceBoundary, lazyWithRetry } from '../../../../../components/LazySurface.js';

export interface MarkdownMathProps {
  value: string;
  display: 'inline' | 'block';
  chemical?: boolean;
}

const CHEM_DIRECTIVE = /\\(?:ce|pu)\{/;
const MATH_COMMAND =
  /\\(?:frac|dfrac|tfrac|sqrt|int|iint|iiint|oint|sum|prod|lim|limsup|liminf|sin|cos|tan|log|ln|exp|partial|nabla|infty|alpha|beta|gamma|delta|theta|lambda|sigma|omega|pi|begin|end|left|right|mathbb|mathcal|mathbf|mathrm|operatorname|binom|choose|vec|hat|bar|dot|ddot|overline|underline)\b/;
const REACTION_ARROW =
  /(?:\s(?:<->|<=>|<=>>|<<=>|->|<-)\s|\\(?:longrightarrow|rightarrow|leftarrow|rightleftharpoons|leftrightarrow|xleftarrow|xrightarrow)\b)/;
const CHEM_SPECIES =
  /\b(?:\d*[A-Z][a-z]?\d+(?:[A-Z][a-z]?\d*)*(?:\^[0-9+-]+|[+-])?|\d*[A-Z][a-z][A-Z][a-z]?\d*|\((?:aq|s|l|g)\))/;
const BARE_MOLECULE =
  /^(?:\d*\s*)?(?:(?:[A-Z][a-z]?\d*)*\([A-Z][a-z]?\d*(?:[A-Z][a-z]?\d*)+\)\d*(?:[A-Z][a-z]?\d*)*|[A-Z][a-z]?\d+(?:[A-Z][a-z]?\d*)+|[A-Z][a-z]?(?:[A-Z][a-z]?\d+)+)(?:\^[0-9+-]+|[+-])?$/;

export function classifyMathKind(value: string, chemical = false): 'math' | 'chem' {
  if (chemical || CHEM_DIRECTIVE.test(value)) return 'chem';
  const trimmed = value.trim();
  if (!trimmed || MATH_COMMAND.test(trimmed) || trimmed.includes('_')) return 'math';
  if (BARE_MOLECULE.test(trimmed)) return 'chem';
  if (REACTION_ARROW.test(trimmed) && CHEM_SPECIES.test(trimmed) && !trimmed.includes('=')) return 'chem';
  return 'math';
}

const LazyMarkdownMathImpl = lazyWithRetry(() => import('./MarkdownMathImpl.js'));

/**
 * Lazy KaTeX + mhchem boundary for inline (`$...$`, `\ce{...}`) and
 * block (`$$...$$`, ```math, ```chem) mathematical and chemical formulas.
 */
export function MarkdownMath({
  value: expr,
  display,
  chemical = false,
}: MarkdownMathProps): React.JSX.Element {
  const kind = classifyMathKind(expr, chemical);
  const label = expr.trim();
  const fallback =
    display === 'block' ? (
      <div className="exec-doc-math-block" data-math-kind={kind} role="math" aria-label={label}>
        <code>{expr}</code>
      </div>
    ) : (
      <span className="exec-doc-math-inline" data-math-kind={kind} role="math" aria-label={label}>
        <code>{expr}</code>
      </span>
    );

  return (
    <LazySurfaceBoundary
      inline={display === 'inline'}
      resetKeys={[expr, display, chemical]}
      fallback={fallback}
    >
      <LazyMarkdownMathImpl value={expr} display={display} chemical={chemical} kind={kind} />
    </LazySurfaceBoundary>
  );
}
