/**
 * The block modality registry.
 *
 * A fenced code block's info string selects how the block is displayed:
 *
 *     ```mermaid        -> rendered as a diagram
 *     ```ts             -> stays source, labelled "ts"
 *     ```d2             -> stays source, labelled "d2"
 *
 * The third case is the one that matters. Agents invent fence languages, and a
 * plan containing a language this build has never heard of must still read as a
 * calm, labelled block. An unknown modality is therefore never an error and
 * never an empty frame: it degrades to source. That is what makes the registry
 * safe to extend without touching the editor.
 */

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
  /**
   * Render `source` to sanitised markup.
   *
   * A renderer must resolve rather than throw for a source error: a diagram the
   * author typed wrong is an ordinary state of a document being written, and it
   * is shown as a message inside the block, not as a broken canvas.
   */
  render(source: string, context: BlockRenderContext): Promise<BlockRenderResult>;
}

/**
 * Diagram sources are held in memory, hashed, and cached. A pathological fence
 * is a document problem, not a rendering problem, so it is refused by size
 * before it reaches a renderer.
 */
export const MAX_BLOCK_SOURCE_BYTES = 16 * 1024;

const modalities = new Map<string, BlockModality>();

/**
 * Register `modality` under each of `languages`.
 *
 * Later registrations win, so a build can override a default without having to
 * unregister it first.
 */
export function registerModality(languages: string[], modality: BlockModality): void {
  for (const language of languages) modalities.set(language.toLowerCase(), modality);
}

/**
 * The first word of a fence info string, lowercased.
 *
 * ```` ```mermaid title="Flow" ```` selects `mermaid`; the rest is the
 * renderer's business, not the registry's.
 */
export function languageOf(info: string): string {
  return info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? '';
}

/** The modality for a fence info string, or null when nothing handles it. */
export function modalityFor(info: string): BlockModality | null {
  const language = languageOf(info);
  return language ? modalities.get(language) ?? null : null;
}
