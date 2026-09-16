/** The block modality registry. */

export interface BlockRenderContext {
  /** True when the app is in dark appearance, so a renderer can match it. */
  dark: boolean;
}

export type BlockRenderResult =
  | { kind: 'svg'; svg: string }
  | { kind: 'error'; message: string };

export interface BlockModality {
  /** Stable id, used for cache keys and telemetry. */
  id: string;
  /** What the block header calls this, in the person's language. */
  label: string;
  /** Render source to sanitised markup or a person-readable error. */
  render(source: string, context: BlockRenderContext): Promise<BlockRenderResult>;
}

/** The maximum diagram source held and rendered in memory. */
export const MAX_BLOCK_SOURCE_BYTES = 16 * 1024;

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
