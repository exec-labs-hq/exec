/** Metadata returned for a workspace file without reading its contents. */
export interface FileMetadata {
  path: string;
  name: string;
  size: number;
  modifiedAt: number;
  language: string;
  contentKind: 'text' | 'binary';
  mode: 'editable' | 'large-readonly' | 'metadata-only' | 'binary';
}
