export type StudioFileOperationResult =
  | { kind: "import"; hashes: string[]; nodeIds: string[] }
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
      error: { code: string; message: string; retryable: boolean };
    };
