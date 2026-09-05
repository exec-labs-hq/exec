/**
 * Mermaid as a block modality.
 *
 * Mermaid covers the whole family a plan actually needs - flowchart, sequence,
 * state, class, ER, gantt, journey, pie, mindmap, timeline, git graph - through
 * one parser selected by the first line of the source. So one registration here
 * gives the canvas every diagram type Mermaid knows, including ones added by a
 * future Mermaid release, with no change to this file.
 *
 * Three deliberate choices:
 *
 * 1. It is imported dynamically. Mermaid is large, and a plan with no diagrams
 *    must not pay for it. The import happens on the first diagram, once.
 * 2. `securityLevel: 'strict'` and `htmlLabels: false`. Plan text can come from
 *    an agent, so a diagram label is untrusted input. Output is sanitised again
 *    on the way out; this is defence in depth, not duplication.
 * 3. Colours and fonts are read from the design tokens at initialise time, so a
 *    diagram belongs to the page instead of arriving in Mermaid's own palette.
 */
import { sanitizeSvg } from './sanitize.js';
import { registerModality, type BlockRenderResult } from './registry.js';

type MermaidApi = typeof import('mermaid')['default'];

let loading: Promise<MermaidApi> | null = null;
let loadedDark: boolean | null = null;
let sequence = 0;

/**
 * Resolve a design token to its computed value.
 *
 * Returns an empty string when the token is missing, which is then dropped
 * rather than replaced. There is deliberately no literal fallback anywhere in
 * this file: a hardcoded colour here would be a second, invisible source of
 * visual truth that only appears when something else is already broken.
 */
function token(name: string): string {
  if (typeof window === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Mermaid's theme configuration, expressed in Exec tokens.
 *
 * Mermaid needs concrete colour strings, not `var(...)` references, because it
 * computes derived shades from them. Reading the computed value keeps the
 * single source of truth in `index.css` while still handing Mermaid something
 * it can do arithmetic on.
 *
 * Any key that does not resolve is omitted, so Mermaid falls back to its own
 * base theme for that one value instead of receiving an empty string it cannot
 * parse.
 */
function themeConfig(): Record<string, string> {
  const foreground = token('--color-foreground');
  const line = token('--color-border-strong');
  const card = token('--color-card');
  const muted = token('--color-muted');
  const candidates: Record<string, string> = {
    background: card,
    primaryColor: muted,
    primaryTextColor: foreground,
    primaryBorderColor: line,
    secondaryColor: token('--color-accent'),
    tertiaryColor: card,
    lineColor: line,
    textColor: foreground,
    mainBkg: muted,
    nodeBorder: line,
    clusterBkg: token('--color-background'),
    clusterBorder: token('--color-border'),
    titleColor: foreground,
    edgeLabelBackground: card,
  };
  return Object.fromEntries(Object.entries(candidates).filter(([, value]) => value !== ''));
}

async function load(dark: boolean): Promise<MermaidApi> {
  if (loading && loadedDark === dark) return loading;
  loadedDark = dark;
  loading = import('mermaid').then((module) => {
    const mermaid = module.default;
    mermaid.initialize({
      startOnLoad: false,
      // Untrusted input: no click handlers, no raw HTML in labels.
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false, curve: 'basis' },
      theme: 'base',
      themeVariables: themeConfig(),
      // Left to Mermaid's own default when the token is unavailable, which is
      // only the case outside a browser.
      fontFamily: token('--font-sans-family') || undefined,
      // Mermaid logs parse failures at warn level; we surface them in the block
      // instead, so the console stays useful for real faults.
      logLevel: 'fatal',
    });
    return mermaid;
  });
  return loading;
}

registerModality(['mermaid'], {
  id: 'mermaid',
  label: 'Diagram',
  async render(source, context): Promise<BlockRenderResult> {
    const mermaid = await load(context.dark);

    // `parse` distinguishes "the author typed this wrong", which deserves a
    // specific message, from "rendering failed", which does not.
    try {
      await mermaid.parse(source);
    } catch {
      return { kind: 'error', message: 'This diagram has a syntax error.' };
    }

    sequence += 1;
    const { svg } = await mermaid.render(`exec-diagram-${sequence}`, source);
    const safe = sanitizeSvg(svg);
    if (!safe) return { kind: 'error', message: 'This diagram could not be drawn.' };
    return { kind: 'svg', svg: safe };
  },
});

/**
 * Force the next render to re-initialise Mermaid.
 *
 * Mermaid holds its theme in module state, so an appearance change has to be
 * pushed into it rather than passed per render.
 */
export function resetMermaidTheme(): void {
  loading = null;
  loadedDark = null;
}
