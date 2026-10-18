import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { resolveCodeBlockLanguage } from '../../../markdown/components/MarkdownCodeBlock.js';
import { blockWidgets } from '../blockWidgets.js';
import {
  looksLikeBareChemicalFormula,
  normalizeMathExpression,
  renderMathToHtml,
} from '../katex.js';
import { modalityFor } from '../registry.js';

let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  host.remove();
});

describe('KaTeX mathematical & mhchem chemical formula engine', () => {
  test('registers math and chem block modalities across all standard fence aliases', () => {
    for (const lang of ['math', 'latex', 'tex', 'katex']) {
      expect(modalityFor(lang)?.id).toBe('math');
    }
    for (const lang of ['chem', 'chemistry', 'mhchem', 'ce']) {
      expect(modalityFor(lang)?.id).toBe('chem');
    }
  });

  test('renders inline and display mathematical formulas via KaTeX', () => {
    const inlineOutcome = renderMathToHtml('E = mc^2 + x_1', { displayMode: false });
    expect(inlineOutcome.kind).toBe('html');
    if (inlineOutcome.kind === 'html') {
      expect(inlineOutcome.html).toContain('katex');
      expect(inlineOutcome.html).not.toContain('katex-display');
    }

    const blockOutcome = renderMathToHtml('\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}', {
      displayMode: true,
    });
    expect(blockOutcome.kind).toBe('html');
    if (blockOutcome.kind === 'html') {
      expect(blockOutcome.html).toContain('katex-display');
    }
  });

  test('renders chemical equations and physical units via mhchem', () => {
    const ceOutcome = renderMathToHtml('\\ce{2H2 + O2 -> 2H2O}', { displayMode: true });
    expect(ceOutcome.kind).toBe('html');
    if (ceOutcome.kind === 'html') {
      expect(ceOutcome.html).toContain('katex');
    }

    const puOutcome = renderMathToHtml('\\pu{123 kJ*mol-1}', { displayMode: false });
    expect(puOutcome.kind).toBe('html');

    const chemBlock = renderMathToHtml('N2 + 3H2 <-> 2NH3\nSO4^2- + Ba^2+ -> BaSO4 v', {
      displayMode: true,
      chemical: true,
    });
    expect(chemBlock.kind).toBe('html');
    if (chemBlock.kind === 'html') {
      expect(chemBlock.html).toContain('BaSO');
    }
  });

  test('detects bare chemical molecules and reaction equations without misclassifying math', () => {
    expect(looksLikeBareChemicalFormula('H2O')).toBe(true);
    expect(looksLikeBareChemicalFormula('H2SO4')).toBe(true);
    expect(looksLikeBareChemicalFormula('C6H12O6')).toBe(true);
    expect(looksLikeBareChemicalFormula('Ca(OH)2')).toBe(true);
    expect(looksLikeBareChemicalFormula('2H2 + O2 -> 2H2O')).toBe(true);
    expect(looksLikeBareChemicalFormula('CH4 + 2O2 -> CO2 + 2H2O')).toBe(true);

    expect(looksLikeBareChemicalFormula('E = mc^2')).toBe(false);
    expect(looksLikeBareChemicalFormula('x_1 + x_2 = y_n')).toBe(false);
    expect(looksLikeBareChemicalFormula('\\frac{a}{b}')).toBe(false);
    expect(looksLikeBareChemicalFormula('f(x) -> 0')).toBe(false);

    expect(normalizeMathExpression('2H2 + O2 -> 2H2O')).toBe('\\ce{2H2 + O2 -> 2H2O}');
  });

  test('reports syntax errors cleanly without throwing', () => {
    const invalid = renderMathToHtml('\\frac{1}{', { displayMode: true });
    expect(invalid.kind).toBe('error');
    if (invalid.kind === 'error') {
      expect(invalid.message.length).toBeGreaterThan(0);
    }
  });

  test('mounts math and chem fenced blocks inside CodeMirror blockWidgets', () => {
    const doc = [
      '```math',
      'E = mc^2',
      '```',
      '',
      '```chem',
      '2H2 + O2 -> 2H2O',
      '```',
      '',
    ].join('\n');

    let state = EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage, extensions: [GFM] }), blockWidgets(true)],
    });
    ensureSyntaxTree(state, state.doc.length, 5_000);
    state = state.update({}).state;
    const view = new EditorView({ state, parent: host });

    const widgets = host.querySelectorAll('.cm-math-widget .exec-doc-math-block');
    expect(widgets.length).toBe(2);
    expect(widgets[0]?.getAttribute('data-math-kind')).toBe('math');
    expect(widgets[1]?.getAttribute('data-math-kind')).toBe('chem');
    view.destroy();
  });

  test('normalizes fenced code block language aliases for Monaco code previews', () => {
    expect(resolveCodeBlockLanguage('ts')).toEqual({
      monacoId: 'typescript',
      label: 'TypeScript',
      extension: 'ts',
    });
    expect(resolveCodeBlockLanguage('py')).toEqual({
      monacoId: 'python',
      label: 'Python',
      extension: 'py',
    });
    expect(resolveCodeBlockLanguage('rs')).toEqual({
      monacoId: 'rust',
      label: 'Rust',
      extension: 'rs',
    });
    expect(resolveCodeBlockLanguage('')).toEqual({
      monacoId: 'plaintext',
      label: 'Code',
      extension: 'txt',
    });
  });
});
