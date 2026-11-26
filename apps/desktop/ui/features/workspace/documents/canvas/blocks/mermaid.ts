/** Mermaid block modality powered synchronously by Pele and themed from CSS tokens. */
import { PeleError, render } from 'pele';
import { clearRenderCache, diagramFonts, renderBlockSync } from './renderQueue.js';
import { registerModality, type BlockModality, type BlockRenderResult } from './registry.js';
import { sanitizeSvg } from './sanitize.js';
import { createLogger } from '../../../../../platform/logging/index.js';

const log = createLogger('canvas-mermaid');

const RENDER_OPTIONS = {
  // The canvas sizes the SVG itself for pan/zoom, so ask for the fixed pixel
  // size instead of `max-width: 100%` and keep the layout independent of the
  // widget width (no `maxWidth`, so no automatic switch to a vertical layout).
  responsive: false,
  // A link in the SVG would navigate the app's webview away from the editor,
  // and a click is how the canvas starts a pan. Diagram links stay inert text.
  links: false,
  // Rendering runs on the main thread, in `toDOM` and on every debounced edit
  // in the source panel. 1M caps dense diagrams while allowing 50k-character
  // flowcharts (~600k characters of SVG).
  outputLimit: 1_000_000,
} as const;

/** Deterministic FNV-1a prefix so two diagrams on a page never share `<title>`/`<desc>` IDs. */
function idPrefix(source: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `pele-${(hash >>> 0).toString(36)}`;
}

const mermaidModality: BlockModality = {
  id: 'mermaid',
  label: 'Diagram',
  render(source): BlockRenderResult {
    let rendered: ReturnType<typeof render>;
    try {
      rendered = render(source, {
        ...RENDER_OPTIONS,
        ...diagramFonts(),
        idPrefix: idPrefix(source),
      });
    } catch (error) {
      if (error instanceof PeleError) {
        return { kind: 'error', message: error.message };
      }
      log.error('Mermaid diagram failed to render', { error });
      const message = error instanceof Error ? error.message : String(error);
      return { kind: 'error', message: `Unexpected error: ${message}` };
    }

    const safe = sanitizeSvg(rendered.svg);
    if (!safe) return { kind: 'error', message: 'This diagram could not be drawn.' };
    return {
      kind: 'svg',
      svg: safe,
      width: rendered.width,
      height: rendered.height,
    };
  },
};

registerModality(['mermaid'], mermaidModality);

/** Synchronous cached Pele render for Mermaid diagrams. */
export function renderMermaid(source: string): BlockRenderResult {
  return renderBlockSync(mermaidModality, source);
}

/** Clear cached renders. */
export function clearMermaidCache(): void {
  clearRenderCache();
}

/** Force the next render to re-read diagram fonts if needed. */
export function resetMermaidTheme(): void {
  // Pele colours diagrams with CSS custom properties (`var(--pele-*)`), so a
  // theme switch recolours existing SVGs at paint time without invalidating the cache.
}
