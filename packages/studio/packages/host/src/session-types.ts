import type { ViewportSnapshot } from "./ops/viewport-memory";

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
export interface HostEvent {
  t: "evt";
  name: string;
  data: Record<string, unknown>;
}

export interface Client {
  actor?: string;
  viewport?: ViewportSnapshot & { pageId: string };
  selection: string[];
}
