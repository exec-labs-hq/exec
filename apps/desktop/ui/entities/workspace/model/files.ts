/** A workspace filesystem entry returned by native. */
export interface FileNode {
  name: string;
  /** Absolute machine path returned by Rust. Never construct this in the UI. */
  path: string;
  kind: 'folder' | 'file';
  badge?: string;
  /** Browser-harness preview only; native file content comes from `read_file`. */
  content?: string;
}

export interface ChangeEntry {
  path: string;
  /** Source path in the comparison tree for a rename. */
  previousPath?: string;
  status: 'M' | 'A' | 'D' | 'U' | 'R';
  additions: number;
  deletions: number;
}

export interface FileContents {
  content: string;
  language: string;
  readOnly?: boolean;
}

export interface FileChunk {
  offset: number;
  nextOffset: number;
  content: string;
  eof: boolean;
}

export interface FileSearchPage {
  matches: Array<{ offset: number; preview: string }>;
  nextCursor?: number;
}
