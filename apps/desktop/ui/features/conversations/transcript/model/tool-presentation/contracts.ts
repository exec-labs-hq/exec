/** How many lines a collapsed row shows before it offers the full payload. */
export const INLINE_LINE_BUDGET = 3;

/** Payloads at or under this many lines render completely inline. */
export const FULL_INLINE_LINE_LIMIT = 8;

export type PresentedTone = 'plain' | 'add' | 'remove' | 'danger';

export interface PresentedLine {
  readonly text: string;
  readonly tone: PresentedTone;
}

export interface InlinePreview {
  readonly text: string;
  readonly totalLines: number;
  readonly truncated: boolean;
}

export interface PresentedBlock {
  /** Human label. Never a semantic type, never a vendor identifier. */
  readonly title: string;
  /** The lines to show inline, already budgeted. */
  readonly lines: readonly PresentedLine[];
  /** Total lines available, so the row can say what opening would reveal. */
  readonly totalLines: number;
  /** True when `lines` is a prefix rather than the whole payload. */
  readonly truncated: boolean;
  /** Full text for the center-pane tab. Null when the body lives in an artifact. */
  readonly body: string | null;
  /** Set when the payload is stored as an artifact and must be streamed. */
  readonly artifactId: string | null;
  /** Monospace is right for code and data, wrong for prose. */
  readonly monospace: boolean;
  readonly mediaType: string | null;
  readonly byteCount: number | null;
  /** The raw semantic type, for support tooling and `title` attributes only. */
  readonly semanticType: string;
}
