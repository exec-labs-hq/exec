/**
 * Synchronous KaTeX + mhchem renderer for mathematical and chemical formulas.
 *
 * Supports:
 * - Standard LaTeX math (`$...$`, `$$...$$`, `\( ... \)`, `\[ ... \]`, ```math / ```latex / ```tex / ```katex)
 * - Chemical equations & physical units via `katex/contrib/mhchem` (`\ce{...}`, `\pu{...}`, ```chem / ```chemistry / ```mhchem)
 * - Automatic `\ce{...}` wrapping for bare chemical formulas and reaction equations.
 */
import './katex-compat.js';
import katex from 'katex';
import 'katex/contrib/mhchem';
import 'katex/dist/katex.min.css';

import { registerModality, type BlockRenderResult } from './registry.js';

export interface MathRenderOptions {
  displayMode: boolean;
  chemical?: boolean;
}

export type MathRenderOutcome =
  | { kind: 'html'; html: string }
  | { kind: 'error'; message: string };

const MATH_LATEX_COMMANDS =
  /\\(?:frac|dfrac|tfrac|sqrt|int|iint|iiint|oint|sum|prod|lim|limsup|liminf|sin|cos|tan|log|ln|exp|partial|nabla|infty|alpha|beta|gamma|delta|theta|lambda|sigma|omega|pi|begin|end|left|right|mathbb|mathcal|mathbf|mathrm|operatorname|binom|choose|vec|hat|bar|dot|ddot|overline|underline)\b/;

const REACTION_ARROW = /(?:\s(?:<->|<=>|<=>>|<<=>|->|<-)\s|\\(?:longrightarrow|rightarrow|leftarrow|rightleftharpoons|leftrightarrow|xleftarrow|xrightarrow)\b)/;

const CHEMICAL_SPECIES_TOKEN =
  /\b(?:\d*[A-Z][a-z]?\d+(?:[A-Z][a-z]?\d*)*(?:\^[0-9+-]+|[+-])?|\d*[A-Z][a-z][A-Z][a-z]?\d*|\((?:aq|s|l|g)\))/;

const STANDALONE_MOLECULE =
  /^(?:\d*\s*)?(?:(?:[A-Z][a-z]?\d*)*\([A-Z][a-z]?\d*(?:[A-Z][a-z]?\d*)+\)\d*(?:[A-Z][a-z]?\d*)*|[A-Z][a-z]?\d+(?:[A-Z][a-z]?\d*)+|[A-Z][a-z]?(?:[A-Z][a-z]?\d+)+)(?:\^[0-9+-]+|[+-])?$/;

/**
 * Detects when an expression written inside `$...$` or `$$...$$` without `\ce{...}`
 * is a bare chemical formula (e.g. `H2O`, `H2SO4`, `C6H12O6`) or a chemical
 * reaction equation (e.g. `2H2 + O2 -> 2H2O`, `CH4 + 2O2 -> CO2 + 2H2O`).
 */
export function looksLikeBareChemicalFormula(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\\ce{') || trimmed.includes('\\pu{')) return false;
  if (MATH_LATEX_COMMANDS.test(trimmed) || trimmed.includes('_')) return false;
  if (STANDALONE_MOLECULE.test(trimmed)) return true;
  if (REACTION_ARROW.test(trimmed) && CHEMICAL_SPECIES_TOKEN.test(trimmed) && !trimmed.includes('=')) {
    return true;
  }
  return false;
}

function wrapChemicalLines(source: string): string {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return '';
  const wrapped = lines.map((line) =>
    line.includes('\\ce{') || line.includes('\\pu{') ? line : `\\ce{${line}}`,
  );
  if (wrapped.length === 1) return wrapped[0]!;
  return `\\begin{gathered}${wrapped.join(' \\\\ ')}\\end{gathered}`;
}

export function normalizeMathExpression(source: string, chemical = false): string {
  const trimmed = source.trim();
  if (!trimmed) return '';
  if (chemical || looksLikeBareChemicalFormula(trimmed)) {
    return wrapChemicalLines(trimmed);
  }
  return trimmed;
}

export function renderMathToHtml(source: string, options: MathRenderOptions): MathRenderOutcome {
  const normalized = normalizeMathExpression(source, options.chemical ?? false);
  if (!normalized) {
    return { kind: 'error', message: 'Empty formula' };
  }
  try {
    const html = katex.renderToString(normalized, {
      displayMode: options.displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      output: 'htmlAndMathml',
    });
    return { kind: 'html', html };
  } catch (error) {
    const message = error instanceof Error ? error.message.replace(/^KaTeX parse error:\s*/i, '') : String(error);
    return { kind: 'error', message };
  }
}

function renderKaTeXBlock(source: string, chemical: boolean): BlockRenderResult {
  const outcome = renderMathToHtml(source, { displayMode: true, chemical });
  if (outcome.kind === 'error') {
    return { kind: 'error', message: outcome.message };
  }
  return { kind: 'svg', svg: outcome.html, width: 0, height: 0 };
}

registerModality(['math', 'latex', 'tex', 'katex'], {
  id: 'math',
  label: 'Math',
  render: (source) => renderKaTeXBlock(source, false),
});

registerModality(['chem', 'chemistry', 'mhchem', 'ce'], {
  id: 'chem',
  label: 'Chemistry',
  render: (source) => renderKaTeXBlock(source, true),
});
