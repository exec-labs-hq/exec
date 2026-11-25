export type StudioImportIssueCode =
  | "file_too_large"
  | "converted_too_large"
  | "dimensions_too_large"
  | "unsupported_format"
  | "unsupported_video_format"
  | "audio_requires_editor"
  | "cloud_not_downloaded"
  | "too_many_files"
  | "unreadable_file"
  | "busy"
  | (string & {});

export interface StudioImportIssue {
  code: StudioImportIssueCode;
  fileName?: string;
  bytes?: number;
  width?: number;
  height?: number;
  failedCount?: number;
  mediaKind?: "image" | "video" | "audio";
  maxBytes?: number;
}
interface StudioImportedTimelineAsset {
  hash: string;
  ext: string;
  kind: "image" | "video" | "audio";
  durationMs?: number;
}

export type StudioFileOperationResult =
  | {
      kind: "import";
      hashes: string[];
      nodeIds: string[];
      assets?: StudioImportedTimelineAsset[];
      skipped?: StudioImportIssue[];
    }
  | { kind: "export_png"; savedPathLabel: string }
  | { kind: "export_fig"; savedPathLabel: string }
  | {
      kind: "duplicate_canvas";
      projectId: string;
      slug: string;
      dirLabel: string;
    };
export type StudioFileOperationStart =
  | { state: "completed"; result: StudioFileOperationResult }
  | { state: "pending"; operationToken: string };
export type StudioFileOperationStatus =
  | { state: "pending" }
  | { state: "completed"; result: StudioFileOperationResult }
  | { state: "cancelled" }
  | {
      state: "failed";
      error: {
        code: StudioImportIssueCode;
        message: string;
        retryable: boolean;
        details?: StudioImportIssue;
      };
    };
