export interface Run {
  id: string;
  actor: string;
  pageId: string;
  leaseId: string;
  changes: Map<
    string,
    { before: string | undefined; after: string | undefined }
  >;
  summary?: {
    created: number;
    updated: number;
    deleted: number;
    images: string[];
  };
  phase: string;
}
