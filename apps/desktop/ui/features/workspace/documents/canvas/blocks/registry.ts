/** The block modality registry. */

export interface BlockRenderContext {
  /** True when the app is in dark appearance, so a renderer can match it. */
  dark: boolean;
}

export type BlockRenderResult =
  | { kind: 'svg'; svg: string; width: number; height: number }
  | { kind: 'error'; message: string };

export interface BlockModality {
  /** Stable id, used for cache keys and telemetry. */
  id: string;
  /** What the block header calls this, in the person's language. */
  label: string;
  /** Render source synchronously to sanitised markup or a person-readable error. */
  render(source: string, context?: BlockRenderContext): BlockRenderResult;
}

/** The maximum diagram source held and rendered in memory (matches Pele's 50k limit). */
export const MAX_BLOCK_SOURCE_BYTES = 50_000;

const modalities = new Map<string, BlockModality>();

/** Register `modality` under each language. Later registrations intentionally win. */
export function registerModality(languages: string[], modality: BlockModality): void {
  for (const language of languages) modalities.set(language.toLowerCase(), modality);
}

/** The first word of a fence info string, lowercased. */
export function languageOf(info: string): string {
  return info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? '';
}

/** The modality for a fence info string, or null when nothing handles it. */
export function modalityFor(info: string): BlockModality | null {
  const language = languageOf(info);
  return language ? modalities.get(language) ?? null : null;
}

const BUILTIN_FENCE_MODALITIES: Readonly<Record<string, 'math' | 'chem' | 'mermaid'>> = {
  math: 'math', latex: 'math', tex: 'math', katex: 'math',
  chem: 'chem', chemistry: 'chem', mhchem: 'chem', ce: 'chem',
  mermaid: 'mermaid',
};

/** Resolve built-in fence modalities before lazy block renderers register themselves. */
export function builtinFenceModalityId(info: string): 'math' | 'chem' | 'mermaid' | null {
  const language = languageOf(info);
  if (!language) return null;
  return BUILTIN_FENCE_MODALITIES[language]
    ?? (modalityFor(info)?.id as 'math' | 'chem' | 'mermaid' | undefined)
    ?? null;
}
