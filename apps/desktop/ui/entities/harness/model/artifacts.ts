export interface HarnessArtifactRange {
  artifactId: string;
  offset: number;
  byteCount: number;
  totalBytes: number;
  dataBase64: string;
}

/** Metadata for one artifact attached to a durable Harness ledger item. */
export interface ItemArtifactSummary {
  artifactId: string;
  byteCount: number;
  mediaType: string;
  storagePath: string;
}
