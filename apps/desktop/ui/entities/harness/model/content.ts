export type SafeContentTarget =
  | { kind: 'file'; path: string }
  | { kind: 'url'; url: string }
  | { kind: 'source'; path: string; line: number; column: number | null }
  | { kind: 'unavailable' };

export type HarnessContentBlockStorage =
  | { kind: 'inline_text'; text: string }
  | { kind: 'inline_json'; value: unknown }
  | { kind: 'artifact'; artifactId: string }
  | { kind: 'reference'; target: SafeContentTarget };

export interface HarnessContentBlock {
  id: string;
  blockKey: string;
  ordinal: number;
  contentModelVersion: number;
  semanticType: string;
  relation: string | null;
  label: string | null;
  mediaType: string | null;
  revision: number;
  storage: HarnessContentBlockStorage;
  metadata: Record<string, unknown> | null;
  complete: boolean;
  contentSha256: string | null;
  byteCount: number | null;
}

export interface HarnessContentBlockPage {
  blocks: HarnessContentBlock[];
  hasMore: boolean;
}
