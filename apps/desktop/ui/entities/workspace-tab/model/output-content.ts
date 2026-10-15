/** Ordered sources for one transcript document; artifacts stay lazy and range-readable. */
export interface OutputContentPart {
  readonly body: string | null;
  readonly artifactId: string | null;
}

export interface OutputOpenRequest {
  readonly blockId: string;
  readonly title: string;
  readonly body: string | null;
  readonly artifactId: string | null;
  readonly mediaType: string | null;
  readonly byteCount: number | null;
  readonly parts?: readonly OutputContentPart[];
}
