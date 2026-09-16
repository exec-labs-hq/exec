/** Mermaid block modality, lazily loaded and configured from UI tokens. */
import { sanitizeSvg } from './sanitize.js';
import { registerModality, type BlockRenderResult } from './registry.js';

type MermaidApi = typeof import('mermaid')['default'];

let loading: Promise<MermaidApi> | null = null;
let loadedDark: boolean | null = null;
let sequence = 0;

function token(name: string): string {
  if (typeof window === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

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
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false, curve: 'basis' },
      theme: 'base',
      themeVariables: themeConfig(),
      fontFamily: token('--font-sans-family') || undefined,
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

/** Force the next render to initialise Mermaid for the current appearance. */
export function resetMermaidTheme(): void {
  loading = null;
  loadedDark = null;
}
