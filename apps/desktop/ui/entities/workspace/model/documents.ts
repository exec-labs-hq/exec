/** How the center pane renders a native-classified workspace document. */
export type DocumentViewerKind = 'pdf' | 'image' | 'unsupported';

/** A recognised native document format, or an unknown extension. */
export interface DocumentFormat {
  kind:
    | 'pdf' | 'png' | 'jpeg' | 'gif' | 'webp' | 'bmp' | 'svg' | 'ico' | 'avif' | 'heic' | 'tiff'
    | 'word' | 'powerpoint' | 'excel' | 'openDocument'
    | 'legacyWord' | 'legacyPowerpoint' | 'legacyExcel'
    | 'accessDatabase' | 'keynote' | 'numbers' | 'pages' | 'archive' | 'unknown';
  extension?: string;
}

/**
 * A document descriptor backed by an opaque native `exec-doc://` capability.
 * It deliberately carries no filesystem path.
 */
export interface DocumentSource {
  capabilityId: string;
  name: string;
  size: number;
  format: DocumentFormat;
  viewerKind: DocumentViewerKind;
  sizeLimit: number;
}
